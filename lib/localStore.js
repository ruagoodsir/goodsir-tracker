const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function formatOffsetDDMMYYYY(daysOffset) {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  return `${dd}/${mm}/${d.getFullYear()}`;
}

function buildDemoSeedRecords() {
  return [
    {
      id: 'GS-DEMO-001',
      name: '陈先生',
      wechat: 'chen_vip',
      phone: '138-0018-8888',
      plan: 'Claude',
      planDetail: 'Max',
      price: 2999,
      currency: 'CNY',
      paid: '是',
      delivered: '是',
      deliveryEmail: 'chen.claude@goodsir.vip',
      accountStatus: 'ON',
      startDate: formatOffsetDDMMYYYY(-28),
      nextRenewalDate: formatOffsetDDMMYYYY(2),
      createdAt: '2026-11-11T09:30:00.000Z',
      updatedAt: '2026-11-11T10:00:00.000Z',
      updatedBy: 'goodsir1',
    },
    {
      id: 'GS-DEMO-002',
      name: '林小姐',
      wechat: 'lin_coffee',
      phone: '+65 9123 4567',
      plan: 'Gemini',
      planDetail: 'Ultra 5X',
      price: 188,
      currency: 'SGD',
      paid: '是',
      delivered: '是',
      deliveryEmail: 'lin.gemini@goodsir.vip',
      accountStatus: 'ON',
      startDate: formatOffsetDDMMYYYY(-26),
      nextRenewalDate: formatOffsetDDMMYYYY(4),
      createdAt: '2026-11-13T14:20:00.000Z',
      updatedAt: '2026-11-13T14:20:00.000Z',
      updatedBy: 'goodsir2',
    },
    {
      id: 'GS-DEMO-003',
      name: '王总',
      wechat: 'wang_666',
      phone: '',
      plan: 'ChatGPT',
      planDetail: 'Pro 200',
      price: 199,
      currency: 'USD',
      paid: '是',
      delivered: '是',
      deliveryEmail: 'wang.gpt@goodsir.vip',
      accountStatus: 'OFF',
      startDate: formatOffsetDDMMYYYY(-10),
      nextRenewalDate: formatOffsetDDMMYYYY(20),
      createdAt: '2026-11-29T11:15:00.000Z',
      updatedAt: '2026-11-29T11:15:00.000Z',
      updatedBy: 'goodsir3',
    },
    {
      id: 'GS-DEMO-004',
      name: 'Alex',
      wechat: '',
      phone: '139-9999-0001',
      plan: 'TBD',
      planDetail: '客户还在对比 Claude 和 Gemini',
      price: 0,
      currency: 'CNY',
      paid: '否',
      delivered: '否',
      deliveryEmail: '',
      accountStatus: '',
      startDate: '0',
      nextRenewalDate: '0',
      createdAt: '2026-12-07T08:00:00.000Z',
      updatedAt: '2026-12-07T08:00:00.000Z',
      updatedBy: 'goodsir4',
    },
  ];
}

function generateRecordId() {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
  return `GS-${stamp}-${rand}`;
}

function createConflictError(currentRecord) {
  const actorNote = currentRecord.updatedBy ? `（操作人：${currentRecord.updatedBy}）` : '';
  return Object.assign(
    new Error(`该记录已被其他管理员更新${actorNote}，请加载最新数据后再修改。`),
    {
      statusCode: 409,
      code: 'CONFLICT',
      currentRecord,
    }
  );
}

class LocalJsonStore {
  constructor(filePath, { seedDemo = true } = {}) {
    this.filePath = filePath;
    this.adminsFilePath = path.join(path.dirname(filePath), 'admins.json');
    this.seedDemo = seedDemo;
    this.mode = 'local';
    this._queue = Promise.resolve();
    this._ensureFile();
  }

  _ensureFile() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.filePath)) {
      const initial = this.seedDemo ? buildDemoSeedRecords() : [];
      fs.writeFileSync(this.filePath, JSON.stringify(initial, null, 2), 'utf8');
    }
    if (!fs.existsSync(this.adminsFilePath)) {
      fs.writeFileSync(this.adminsFilePath, '[]', 'utf8');
    }
  }

  _readAll() {
    this._ensureFile();
    const raw = fs.readFileSync(this.filePath, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.map((r) => ({
            planDetail: '',
            deliveryEmail: '',
            accountStatus: '',
            nextRenewalDate: '0',
            updatedBy: '',
            ...r,
          }))
        : [];
    } catch {
      return [];
    }
  }

  _writeAll(records) {
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(records, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  _readAdmins() {
    this._ensureFile();
    const raw = fs.readFileSync(this.adminsFilePath, 'utf8');
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  _writeAdmins(admins) {
    const tmpPath = `${this.adminsFilePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(admins, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.adminsFilePath);
  }

  _enqueue(fn) {
    const next = this._queue.then(fn, fn);
    this._queue = next.catch(() => {});
    return next;
  }

  async list() {
    return this._enqueue(() => this._readAll());
  }

  async create(data, { actor = '' } = {}) {
    return this._enqueue(() => {
      const records = this._readAll();
      const now = new Date().toISOString();
      const record = {
        id: generateRecordId(),
        ...data,
        createdAt: now,
        updatedAt: now,
        updatedBy: actor,
      };
      records.push(record);
      this._writeAll(records);
      return record;
    });
  }

  async update(id, data, { expectedUpdatedAt = null, actor = '' } = {}) {
    return this._enqueue(() => {
      const records = this._readAll();
      const idx = records.findIndex((r) => r.id === id);
      if (idx === -1) return null;

      const existing = records[idx];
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
      records[idx] = updated;
      this._writeAll(records);
      return updated;
    });
  }

  async remove(id) {
    return this._enqueue(() => {
      const records = this._readAll();
      const idx = records.findIndex((r) => r.id === id);
      if (idx === -1) return false;
      records.splice(idx, 1);
      this._writeAll(records);
      return true;
    });
  }

  // --- Dynamic Admin Accounts ---
  async listAdmins() {
    return this._enqueue(() => this._readAdmins());
  }

  async addAdmin({ username, passwordHash, createdBy = '' }) {
    return this._enqueue(() => {
      const admins = this._readAdmins();
      if (admins.some((a) => String(a.username).toLowerCase() === username.toLowerCase())) {
        throw Object.assign(new Error(`管理员「${username}」已存在`), { statusCode: 409 });
      }
      const entry = {
        username,
        passwordHash,
        createdBy,
        createdAt: new Date().toISOString(),
      };
      admins.push(entry);
      this._writeAdmins(admins);
      return entry;
    });
  }

  async removeAdmin(username) {
    return this._enqueue(() => {
      const admins = this._readAdmins();
      const idx = admins.findIndex(
        (a) => String(a.username).toLowerCase() === String(username).toLowerCase()
      );
      if (idx === -1) return false;
      admins.splice(idx, 1);
      this._writeAdmins(admins);
      return true;
    });
  }

  getStatus() {
    return {
      mode: 'local',
      label: '本地模式（未连接 Google Sheets）',
      connected: false,
      sheetName: null,
      sheetIdPreview: null,
      storagePath: path.relative(process.cwd(), this.filePath),
      concurrencyProtection: '写操作串行锁 + 修改冲突检测已启用',
      message: '当前数据保存在本地 JSON 文件。在 .env 中填入 Google Sheets 配置后会自动切换为云端表格同步。',
    };
  }
}

module.exports = { LocalJsonStore, generateRecordId, createConflictError };
