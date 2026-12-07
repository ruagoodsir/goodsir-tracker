const { generateRecordId, createConflictError } = require('./localStore');

const ADMINS_CACHE_TTL_MS = 15 * 1000;

/**
 * Zero-Google-Cloud storage adapter backed by a Google Sheets Apps Script Web App.
 * Works directly inside Google Drive (Extensions -> Apps Script -> Deploy as Web App).
 * Combines local serialized write queue + Apps Script server-side LockService + optimistic locking.
 */
class AppsScriptStore {
  constructor({ webAppUrl, secret, fetchImpl = fetch }) {
    this.mode = 'sheets';
    this.subMode = 'apps-script';
    this.webAppUrl = String(webAppUrl || '').trim();
    this.secret = String(secret || '').trim();
    this._fetch = fetchImpl;
    this._writeQueue = Promise.resolve();
    this._adminsCache = null;
    this._adminsCacheAt = 0;
  }

  _enqueueWrite(fn) {
    const next = this._writeQueue.then(fn, fn);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  async _call(action, payload = {}) {
    const res = await this._fetch(this.webAppUrl, {
      method: 'POST',
      redirect: 'follow',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body: JSON.stringify({
        secret: this.secret,
        action,
        ...payload,
      }),
    });

    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error(
        `Apps Script 返回了非 JSON 响应（HTTP ${res.status}）。请确认部署权限已设为「任何人（Anyone）」，且 URL 以 /exec 结尾。`
      );
    }

    if (!res.ok) {
      throw new Error(json.message || `Apps Script 请求失败 (HTTP ${res.status})`);
    }
    if (json && json.ok === false) {
      if (json.status === 409 && json.code === 'CONFLICT' && json.currentRecord) {
        throw createConflictError(json.currentRecord);
      }
      throw Object.assign(new Error(json.message || 'Apps Script 操作失败'), {
        statusCode: json.status || 500,
        code: json.code,
      });
    }

    return json;
  }

  async list() {
    const json = await this._call('listRecords');
    return Array.isArray(json.records) ? json.records : [];
  }

  async create(data, { actor = '' } = {}) {
    return this._enqueueWrite(async () => {
      const now = new Date().toISOString();
      const record = {
        id: generateRecordId(),
        ...data,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
      };
      const json = await this._call('createRecord', { record });
      return json.record || record;
    });
  }

  async update(id, data, { expectedUpdatedAt = null, actor = '' } = {}) {
    return this._enqueueWrite(async () => {
      try {
        const json = await this._call('updateRecord', {
          id,
          data,
          expectedUpdatedAt,
          actor,
        });
        return json.record || null;
      } catch (err) {
        if (err.statusCode === 404) return null;
        throw err;
      }
    });
  }

  async remove(id) {
    return this._enqueueWrite(async () => {
      const json = await this._call('deleteRecord', { id });
      return Boolean(json.deleted);
    });
  }

  async listAdmins({ bypassCache = false } = {}) {
    if (!bypassCache && this._adminsCache && Date.now() - this._adminsCacheAt < ADMINS_CACHE_TTL_MS) {
      return this._adminsCache;
    }
    const json = await this._call('listAdmins');
    const admins = Array.isArray(json.admins) ? json.admins : [];
    this._adminsCache = admins;
    this._adminsCacheAt = Date.now();
    return admins;
  }

  async addAdmin({ username, passwordHash, createdBy = '' }) {
    return this._enqueueWrite(async () => {
      const admin = {
        username,
        passwordHash,
        createdBy,
        createdAt: new Date().toISOString(),
      };
      await this._call('addAdmin', { admin });
      this._adminsCache = null;
      return admin;
    });
  }

  async removeAdmin(username) {
    return this._enqueueWrite(async () => {
      const json = await this._call('removeAdmin', { username });
      this._adminsCache = null;
      return Boolean(json.removed);
    });
  }

  getStatus() {
    const preview =
      this.webAppUrl.length > 42
        ? `${this.webAppUrl.slice(0, 32)}...${this.webAppUrl.slice(-8)}`
        : this.webAppUrl;
    return {
      mode: 'sheets',
      label: '已连接 Google Sheets（Apps Script 直连）',
      connected: true,
      sheetName: 'GoodSirRecords',
      sheetIdPreview: preview,
      storagePath: null,
      concurrencyProtection: 'Google 服务端 LockService 锁 + 修改冲突检测已启用',
      message: '已通过 Google Drive 内置 Apps Script 直连你的 Google Sheet，所有操作实时同步。',
    };
  }
}

module.exports = { AppsScriptStore };
