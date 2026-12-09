const crypto = require('node:crypto');
const { SHEET_HEADERS, ADMIN_SHEET_HEADERS } = require('./validation');
const { generateRecordId, createConflictError } = require('./localStore');

const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SHEETS_API_BASE = 'https://sheets.googleapis.com/v4/spreadsheets';
const SHEETS_SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const ADMINS_CACHE_TTL_MS = 15 * 1000;

function base64UrlEncode(input) {
  return Buffer.from(input).toString('base64url');
}

function normalizePrivateKey(rawKey) {
  if (!rawKey) return '';
  return rawKey.replace(/\\n/g, '\n').trim();
}

function rowToRecord(row) {
  const [
    id = '',
    name = '',
    wechat = '',
    phone = '',
    plan = 'TBD',
    planDetail = '',
    price = '0',
    currency = 'CNY',
    paid = '否',
    delivered = '否',
    deliveryEmail = '',
    accountStatus = '',
    startDate = '0',
    nextRenewalDate = '0',
    createdAt = '',
    updatedAt = '',
    updatedBy = '',
  ] = row;

  const numPrice = Number(price);
  return {
    id: String(id).trim(),
    name: String(name),
    wechat: String(wechat),
    phone: String(phone),
    plan: String(plan),
    planDetail: String(planDetail),
    price: Number.isFinite(numPrice) ? numPrice : 0,
    currency: String(currency),
    paid: String(paid),
    delivered: String(delivered),
    deliveryEmail: String(deliveryEmail),
    accountStatus: String(accountStatus),
    startDate: String(startDate || '0'),
    nextRenewalDate: String(nextRenewalDate || '0'),
    createdAt: String(createdAt),
    updatedAt: String(updatedAt),
    updatedBy: String(updatedBy),
  };
}

function recordToRow(record) {
  return [
    record.id,
    record.name,
    record.wechat,
    record.phone,
    record.plan,
    record.planDetail || '',
    record.price,
    record.currency,
    record.paid,
    record.delivered,
    record.deliveryEmail || '',
    record.accountStatus || '',
    record.startDate,
    record.nextRenewalDate || '0',
    record.createdAt,
    record.updatedAt,
    record.updatedBy || '',
  ];
}

function rowToAdmin(row) {
  const [username = '', passwordHash = '', createdBy = '', createdAt = ''] = row;
  return {
    username: String(username).trim(),
    passwordHash: String(passwordHash).trim(),
    createdBy: String(createdBy).trim(),
    createdAt: String(createdAt).trim(),
  };
}

/**
 * Zero-dependency Google Sheets API v4 Store using Service Account JWT (RS256).
 * Includes:
 * - Serialized write queue (mutex) to prevent row-shift races on concurrent updates/deletes
 * - Optimistic concurrency conflict check (expectedUpdatedAt -> HTTP 409)
 * - Operator tracking (Column M: 最后操作人)
 * - Dynamic admin accounts stored in a sibling tab (GoodSirAdmins)
 */
class GoogleSheetsStore {
  constructor({ spreadsheetId, sheetName, adminSheetName, clientEmail, privateKey }) {
    this.mode = 'sheets';
    this.spreadsheetId = spreadsheetId;
    this.sheetName = sheetName || 'GoodSirRecords';
    this.adminSheetName = adminSheetName || 'GoodSirAdmins';
    this.clientEmail = clientEmail;
    this.privateKey = normalizePrivateKey(privateKey);

    this._accessToken = null;
    this._tokenExpiry = 0;
    this._sheetNumericId = null;
    this._adminSheetNumericId = null;
    this._initialized = false;
    this._adminsInitialized = false;

    // Serialized write mutex: guarantees all mutating Sheets operations run strictly in order
    this._writeQueue = Promise.resolve();

    // Short TTL cache for dynamic admins so auth checks stay fast
    this._adminsCache = null;
    this._adminsCacheAt = 0;
  }

  _enqueueWrite(fn) {
    const next = this._writeQueue.then(fn, fn);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  async _getAccessToken() {
    const nowSec = Math.floor(Date.now() / 1000);
    if (this._accessToken && nowSec < this._tokenExpiry - 60) {
      return this._accessToken;
    }

    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64UrlEncode(
      JSON.stringify({
        iss: this.clientEmail,
        scope: SHEETS_SCOPE,
        aud: GOOGLE_TOKEN_URL,
        iat: nowSec,
        exp: nowSec + 3600,
      })
    );
    const unsignedJwt = `${header}.${claims}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsignedJwt);
    signer.end();
    const signature = signer.sign(this.privateKey, 'base64url');
    const assertion = `${unsignedJwt}.${signature}`;

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google OAuth token 换取失败 (${res.status}): ${errText}`);
    }

    const json = await res.json();
    this._accessToken = json.access_token;
    this._tokenExpiry = nowSec + Number(json.expires_in || 3600);
    return this._accessToken;
  }

  async _sheetsFetch(endpointPath, options = {}) {
    const token = await this._getAccessToken();
    const url = `${SHEETS_API_BASE}/${encodeURIComponent(this.spreadsheetId)}${endpointPath}`;
    const res = await fetch(url, {
      ...options,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...(options.headers || {}),
      },
    });
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Google Sheets API 错误 (${res.status}): ${errText}`);
    }
    return res.json();
  }

  async _ensureTab(tabTitle, headers, lastColLetter) {
    const meta = await this._sheetsFetch('?fields=sheets.properties');
    const sheets = meta.sheets || [];
    const existing = sheets.find((s) => s.properties && s.properties.title === tabTitle);

    let numericId;
    if (existing) {
      numericId = existing.properties.sheetId;
    } else {
      const created = await this._sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: [{ addSheet: { properties: { title: tabTitle } } }],
        }),
      });
      numericId = created.replies[0].addSheet.properties.sheetId;
    }

    const range = encodeURIComponent(`'${tabTitle}'!A1:${lastColLetter}1`);
    const headerRes = await this._sheetsFetch(`/values/${range}`);
    const firstRow = (headerRes.values && headerRes.values[0]) || [];
    if (firstRow.length < headers.length || firstRow[0] !== headers[0]) {
      await this._sheetsFetch(`/values/${range}?valueInputOption=RAW`, {
        method: 'PUT',
        body: JSON.stringify({ values: [headers] }),
      });
    }

    return numericId;
  }

  async _ensureSheetAndHeaders() {
    if (this._initialized && this._sheetNumericId !== null) return;
    this._sheetNumericId = await this._ensureTab(this.sheetName, SHEET_HEADERS, 'Q');
    this._initialized = true;
  }

  async _ensureAdminSheetAndHeaders() {
    if (this._adminsInitialized && this._adminSheetNumericId !== null) return;
    this._adminSheetNumericId = await this._ensureTab(
      this.adminSheetName,
      ADMIN_SHEET_HEADERS,
      'D'
    );
    this._adminsInitialized = true;
  }

  async _fetchAllRows() {
    await this._ensureSheetAndHeaders();
    const range = encodeURIComponent(`'${this.sheetName}'!A2:Q`);
    const res = await this._sheetsFetch(`/values/${range}?valueRenderOption=UNFORMATTED_VALUE`);
    return res.values || [];
  }

  async list() {
    const rows = await this._fetchAllRows();
    return rows.filter((row) => row && row[0]).map(rowToRecord);
  }

  async create(data, { actor = '' } = {}) {
    return this._enqueueWrite(async () => {
      await this._ensureSheetAndHeaders();
      const now = new Date().toISOString();
      const record = {
        id: generateRecordId(),
        ...data,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
      };
      const range = encodeURIComponent(`'${this.sheetName}'!A:Q`);
      await this._sheetsFetch(
        `/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        {
          method: 'POST',
          body: JSON.stringify({ values: [recordToRow(record)] }),
        }
      );
      return record;
    });
  }

  async update(id, data, { expectedUpdatedAt = null, actor = '' } = {}) {
    return this._enqueueWrite(async () => {
      const rows = await this._fetchAllRows();
      const idx = rows.findIndex((row) => row && String(row[0]).trim() === id);
      if (idx === -1) return null;

      const existing = rowToRecord(rows[idx]);
      if (expectedUpdatedAt && existing.updatedAt && existing.updatedAt !== expectedUpdatedAt) {
        throw createConflictError(existing);
      }

      const updated = {
        ...existing,
        ...data,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: new Date().toISOString(),
        updatedBy: actor || existing.updatedBy || '',
      };
      const sheetRowNumber = idx + 2; // Row 1 is headers
      const range = encodeURIComponent(`'${this.sheetName}'!A${sheetRowNumber}:Q${sheetRowNumber}`);
      await this._sheetsFetch(`/values/${range}?valueInputOption=RAW`, {
        method: 'PUT',
        body: JSON.stringify({ values: [recordToRow(updated)] }),
      });
      return updated;
    });
  }

  async remove(id) {
    return this._enqueueWrite(async () => {
      const rows = await this._fetchAllRows();
      const idx = rows.findIndex((row) => row && String(row[0]).trim() === id);
      if (idx === -1) return false;

      const rowIndex0Based = idx + 1; // Row 0 is headers
      await this._sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              deleteDimension: {
                range: {
                  sheetId: this._sheetNumericId,
                  dimension: 'ROWS',
                  startIndex: rowIndex0Based,
                  endIndex: rowIndex0Based + 1,
                },
              },
            },
          ],
        }),
      });
      return true;
    });
  }

  // --- Dynamic Admin Accounts (stored in sibling tab GoodSirAdmins) ---
  async _fetchAdminRows() {
    await this._ensureAdminSheetAndHeaders();
    const range = encodeURIComponent(`'${this.adminSheetName}'!A2:D`);
    const res = await this._sheetsFetch(`/values/${range}?valueRenderOption=UNFORMATTED_VALUE`);
    return res.values || [];
  }

  async listAdmins({ bypassCache = false } = {}) {
    if (!bypassCache && this._adminsCache && Date.now() - this._adminsCacheAt < ADMINS_CACHE_TTL_MS) {
      return this._adminsCache;
    }
    const rows = await this._fetchAdminRows();
    const admins = rows.filter((row) => row && row[0]).map(rowToAdmin);
    this._adminsCache = admins;
    this._adminsCacheAt = Date.now();
    return admins;
  }

  async addAdmin({ username, passwordHash, createdBy = '' }) {
    return this._enqueueWrite(async () => {
      const admins = await this.listAdmins({ bypassCache: true });
      if (admins.some((a) => a.username.toLowerCase() === username.toLowerCase())) {
        throw Object.assign(new Error(`管理员「${username}」已存在`), { statusCode: 409 });
      }
      const entry = {
        username,
        passwordHash,
        createdBy,
        createdAt: new Date().toISOString(),
      };
      const range = encodeURIComponent(`'${this.adminSheetName}'!A:D`);
      await this._sheetsFetch(
        `/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        {
          method: 'POST',
          body: JSON.stringify({
            values: [[entry.username, entry.passwordHash, entry.createdBy, entry.createdAt]],
          }),
        }
      );
      this._adminsCache = [...admins, entry];
      this._adminsCacheAt = Date.now();
      return entry;
    });
  }

  async removeAdmin(username) {
    return this._enqueueWrite(async () => {
      const rows = await this._fetchAdminRows();
      const idx = rows.findIndex(
        (row) => row && String(row[0]).trim().toLowerCase() === String(username).toLowerCase()
      );
      if (idx === -1) return false;

      const rowIndex0Based = idx + 1;
      await this._sheetsFetch(':batchUpdate', {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              deleteDimension: {
                range: {
                  sheetId: this._adminSheetNumericId,
                  dimension: 'ROWS',
                  startIndex: rowIndex0Based,
                  endIndex: rowIndex0Based + 1,
                },
              },
            },
          ],
        }),
      });
      this._adminsCache = null;
      return true;
    });
  }

  getStatus() {
    const id = this.spreadsheetId || '';
    const masked = id.length > 10 ? `${id.slice(0, 6)}...${id.slice(-4)}` : id;
    return {
      mode: 'sheets',
      label: '已连接 Google Sheets',
      connected: true,
      sheetName: this.sheetName,
      sheetIdPreview: masked,
      storagePath: null,
      concurrencyProtection: '写操作串行锁 + 修改冲突检测已启用',
      message: `所有新增、修改和删除都会实时同步到 Google Sheets 工作表「${this.sheetName}」。`,
    };
  }
}

module.exports = { GoogleSheetsStore, rowToRecord, recordToRow };
