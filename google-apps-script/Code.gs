/**
 * GoodSir Tracker — Google Apps Script Serverless Backend (v4)
 * 支持：
 * 1. GitHub Pages / 手机 PWA App 直连（内置管理员登录 + HMAC-SHA256 签名 Token，前端零密码）
 * 2. Node.js 服务端直连（兼容 API_SECRET 模式）
 * 3. LockService.getScriptLock() 服务端写操作排队锁 + 乐观锁冲突检测（409）
 * 4. 17 列 GoodSirRecords（含具体计划、交付号邮箱、账号状态 ON/OFF、下次续费时间）与 GoodSirAdmins，旧表自动无损迁移
 */

// ==================== 配置区（仅保存在你的私人 Google Sheet 内） ====================

// 1. 4 个内置管理员账号密码（可随意改成你们 4 人的账号与强密码，也支持在网页内继续新增）
const BUILTIN_ADMINS = [
  { username: 'goodsir1', password: 'goodsir2026' },
  { username: 'goodsir2', password: 'goodsir2026' },
  { username: 'goodsir3', password: 'goodsir2026' },
  { username: 'goodsir4', password: 'goodsir2026' },
];

// 2. 登录 Token 签名密钥（请替换为一串随机长字符）
const TOKEN_SECRET = 'REPLACE_WITH_RANDOM_TOKEN_SECRET';

// 3. （可选）供本地 Node.js 服务端调用的密钥
const API_SECRET = 'REPLACE_WITH_RANDOM_API_SECRET';

// Token 有效期：7 天
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// ==================== 常量与表头 ====================

const RECORDS_SHEET_NAME = 'GoodSirRecords';
const ADMINS_SHEET_NAME = 'GoodSirAdmins';

const PLAN_OPTIONS_MAP = {
  Claude: ['Pro', 'Max', 'Ultra'],
  Gemini: ['Pro', 'Ultra 5X', 'Ultra 20X'],
  ChatGPT: ['Plus', 'Pro 100', 'Pro 200', 'Pro 500'],
  Grok: ['Premium', 'Super', 'Ultra'],
  TBD: [],
};

const ALLOWED_PLANS = ['Claude', 'Gemini', 'ChatGPT', 'Grok', 'TBD'];
const ALLOWED_YES_NO = ['是', '否'];
const ALLOWED_ACCOUNT_STATUS = ['ON', 'OFF'];

const RECORD_HEADERS = [
  'ID',
  'Name/称号',
  '微信号',
  '电话',
  '购买方案',
  '具体计划',
  '方案价格',
  '币种',
  '是否支付',
  '是否交付',
  '交付号邮箱',
  '账号状态',
  '方案开始时间',
  '下次续费时间',
  '创建时间',
  '更新时间',
  '最后操作人',
];

const ADMIN_HEADERS = ['用户名', '密码哈希', '添加人', '创建时间'];

// ==================== HTTP 入口 ====================

function doGet() {
  return jsonResponse({
    ok: true,
    service: 'GoodSir Tracker Apps Script v4',
    message: '服务正常运行中，请通过 GoodSir Tracker 打开。',
  });
}

function doPost(e) {
  try {
    const raw = e && e.postData && e.postData.contents ? e.postData.contents : '{}';
    const req = JSON.parse(raw);
    const action = String(req.action || '');

    if (!TOKEN_SECRET || TOKEN_SECRET === 'REPLACE_WITH_RANDOM_TOKEN_SECRET') {
      return jsonResponse({
        ok: false,
        status: 500,
        message: '请先在 Apps Script 的 Code.gs 顶部设置 TOKEN_SECRET。',
      });
    }

    // --- 公开接口：管理员登录 ---
    if (action === 'login') {
      return handleLogin(req.username, req.password);
    }

    // --- 检查登录状态（支持 Token 或 Node 服务端 API_SECRET） ---
    const isServerSecretValid =
      API_SECRET &&
      API_SECRET !== 'REPLACE_WITH_RANDOM_API_SECRET' &&
      String(req.secret || '') === API_SECRET;

    let actor = '';
    if (isServerSecretValid) {
      actor = String(req.actor || 'server');
    } else {
      const session = verifyToken(req.token);
      if (action === 'me') {
        if (!session) return jsonResponse({ ok: true, authenticated: false });
        return jsonResponse({
          ok: true,
          authenticated: true,
          user: { username: session.username },
          storage: getStorageMeta(),
        });
      }
      if (!session) {
        return jsonResponse({
          ok: false,
          status: 401,
          message: '请先登录管理员账号。',
        });
      }
      actor = session.username;
    }

    if (action === 'me') {
      return jsonResponse({
        ok: true,
        authenticated: true,
        user: { username: actor },
        storage: getStorageMeta(),
      });
    }

    if (action === 'ping') {
      ensureRecordsSheet();
      return jsonResponse({ ok: true, sheetName: RECORDS_SHEET_NAME, storage: getStorageMeta() });
    }

    if (action === 'listRecords') {
      return jsonResponse({
        ok: true,
        records: listRecords(),
        storage: getStorageMeta(),
        serverTime: new Date().toISOString(),
      });
    }

    if (action === 'listAdmins') {
      return jsonResponse({
        ok: true,
        admins: isServerSecretValid ? listDynamicAdminsRaw() : getPublicAdminsList(),
        currentUser: actor,
      });
    }

    // --- 所有写入/修改/删除操作全部进入 Google 服务端排队锁 ---
    const lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      if (action === 'createRecord') {
        if (isServerSecretValid && req.record) {
          const created = createRecordRow(req.record);
          return jsonResponse({ ok: true, record: created });
        }
        const validated = validateRecordInput(req.data || req);
        if (!validated.ok) {
          return jsonResponse({
            ok: false,
            status: 400,
            message: validated.message,
            errors: validated.errors,
          });
        }
        const now = new Date().toISOString();
        const record = {
          id: generateRecordId(),
          name: validated.data.name,
          wechat: validated.data.wechat,
          phone: validated.data.phone,
          plan: validated.data.plan,
          planDetail: validated.data.planDetail,
          price: validated.data.price,
          currency: validated.data.currency,
          paid: validated.data.paid,
          delivered: validated.data.delivered,
          deliveryEmail: validated.data.deliveryEmail,
          accountStatus: validated.data.accountStatus,
          startDate: validated.data.startDate,
          nextRenewalDate: validated.data.nextRenewalDate,
          createdAt: now,
          updatedAt: now,
          updatedBy: actor,
        };
        createRecordRow(record);
        return jsonResponse({
          ok: true,
          record: record,
          message: '已登记「' + record.name + '」',
        });
      }

      if (action === 'updateRecord') {
        const payload = req.data || req;
        const validated = validateRecordInput(payload);
        if (!validated.ok) {
          return jsonResponse({
            ok: false,
            status: 400,
            message: validated.message,
            errors: validated.errors,
          });
        }
        const result = updateRecord(
          req.id,
          validated.data,
          req.expectedUpdatedAt || null,
          isServerSecretValid ? String(req.actor || '') : actor
        );
        return jsonResponse(result);
      }

      if (action === 'deleteRecord') {
        const deleted = deleteRecord(req.id);
        if (!deleted && !isServerSecretValid) {
          return jsonResponse({ ok: false, status: 404, message: '未找到该条记录。' });
        }
        return jsonResponse({ ok: true, deleted: deleted, message: '已删除该条记录' });
      }

      if (action === 'addAdmin') {
        if (isServerSecretValid && req.admin) {
          return jsonResponse(addAdminRaw(req.admin));
        }
        return jsonResponse(handleAddDynamicAdmin(req.username, req.password, actor));
      }

      if (action === 'removeAdmin') {
        if (!isServerSecretValid) {
          const target = String(req.username || '').trim();
          if (target.toLowerCase() === actor.toLowerCase()) {
            return jsonResponse({
              ok: false,
              status: 400,
              message: '不能删除当前正在登录的管理员账号',
            });
          }
          if (hasBuiltinAdmin(target)) {
            return jsonResponse({
              ok: false,
              status: 400,
              message: '该账号为 Code.gs 内置管理员，如需修改请直接在 Apps Script 中编辑',
            });
          }
        }
        const removed = removeAdmin(req.username);
        if (!removed && !isServerSecretValid) {
          return jsonResponse({ ok: false, status: 404, message: '未找到该管理员账号' });
        }
        return jsonResponse({
          ok: true,
          removed: removed,
          message: '已移除管理员「' + req.username + '」',
        });
      }

      return jsonResponse({ ok: false, status: 400, message: '未知操作: ' + action });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonResponse({
      ok: false,
      status: 500,
      message: 'Apps Script 执行出错: ' + (err && err.message ? err.message : String(err)),
    });
  }
}

function getStorageMeta() {
  return {
    mode: 'sheets',
    label: '已连接 Google Sheets（直连模式）',
    connected: true,
    sheetName: RECORDS_SHEET_NAME,
    sheetIdPreview: 'Google Drive Apps Script',
    storagePath: null,
    concurrencyProtection: 'Google 服务端 LockService 锁 + 修改冲突检测已启用',
    message: '手机 App 直连你的 Google Sheet，所有操作实时同步，无需后端服务器。',
  };
}

function jsonResponse(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

// ==================== 鉴权与密码哈希 ====================

function bytesToHex(bytes) {
  return bytes
    .map(function (b) {
      return ('0' + (b & 0xff).toString(16)).slice(-2);
    })
    .join('');
}

function sha256Hex(str) {
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  return bytesToHex(bytes);
}

function hashDynamicPassword(password) {
  const salt = Utilities.getUuid().replace(/-/g, '').slice(0, 16);
  const digest = sha256Hex(salt + ':' + String(password));
  return 'sha256:' + salt + ':' + digest;
}

function verifyDynamicPassword(password, storedHash) {
  if (!storedHash) return false;
  const parts = String(storedHash).split(':');
  if (parts.length !== 3 || parts[0] !== 'sha256') return false;
  const salt = parts[1];
  const expected = parts[2];
  return sha256Hex(salt + ':' + String(password)) === expected;
}

function hasBuiltinAdmin(username) {
  const target = String(username || '').trim().toLowerCase();
  for (let i = 0; i < BUILTIN_ADMINS.length; i++) {
    if (BUILTIN_ADMINS[i].username.toLowerCase() === target) return true;
  }
  return false;
}

function signToken(username) {
  const payload = {
    u: username,
    iat: Date.now(),
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Utilities.base64EncodeWebSafe(JSON.stringify(payload)).replace(/=+$/, '');
  const sigBytes = Utilities.computeHmacSha256Signature(encoded, TOKEN_SECRET);
  const sig = Utilities.base64EncodeWebSafe(sigBytes).replace(/=+$/, '');
  return encoded + '.' + sig;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const encoded = parts[0];
  const sig = parts[1];
  const expectedSigBytes = Utilities.computeHmacSha256Signature(encoded, TOKEN_SECRET);
  const expectedSig = Utilities.base64EncodeWebSafe(expectedSigBytes).replace(/=+$/, '');
  if (sig !== expectedSig) return null;

  try {
    const jsonStr = Utilities.newBlob(Utilities.base64DecodeWebSafe(encoded)).getDataAsString();
    const payload = JSON.parse(jsonStr);
    if (!payload || !payload.u || typeof payload.exp !== 'number' || Date.now() > payload.exp) {
      return null;
    }
    const username = String(payload.u).trim();
    if (hasBuiltinAdmin(username)) return { username: username };
    const dyn = listDynamicAdminsRaw();
    for (let i = 0; i < dyn.length; i++) {
      if (dyn[i].username.toLowerCase() === username.toLowerCase()) {
        return { username: dyn[i].username };
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

function handleLogin(username, password) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  if (!cleanUser || !cleanPass) {
    return jsonResponse({ ok: false, status: 400, message: '请输入账号和密码' });
  }

  for (let i = 0; i < BUILTIN_ADMINS.length; i++) {
    const acc = BUILTIN_ADMINS[i];
    if (acc.username.toLowerCase() === cleanUser.toLowerCase()) {
      if (acc.password === cleanPass) {
        return jsonResponse({
          ok: true,
          token: signToken(acc.username),
          user: { username: acc.username },
          storage: getStorageMeta(),
          message: '登录成功，欢迎 ' + acc.username,
        });
      }
      return jsonResponse({ ok: false, status: 401, message: '账号或密码错误，请重新输入。' });
    }
  }

  const dyn = listDynamicAdminsRaw();
  for (let i = 0; i < dyn.length; i++) {
    const acc = dyn[i];
    if (acc.username.toLowerCase() === cleanUser.toLowerCase()) {
      if (verifyDynamicPassword(cleanPass, acc.passwordHash)) {
        return jsonResponse({
          ok: true,
          token: signToken(acc.username),
          user: { username: acc.username },
          storage: getStorageMeta(),
          message: '登录成功，欢迎 ' + acc.username,
        });
      }
      return jsonResponse({ ok: false, status: 401, message: '账号或密码错误，请重新输入。' });
    }
  }

  return jsonResponse({ ok: false, status: 401, message: '账号或密码错误，请重新输入。' });
}

function getPublicAdminsList() {
  const list = [];
  for (let i = 0; i < BUILTIN_ADMINS.length; i++) {
    list.push({
      username: BUILTIN_ADMINS[i].username,
      source: 'env',
      createdBy: '内置配置',
      createdAt: '',
    });
  }
  const dyn = listDynamicAdminsRaw();
  for (let i = 0; i < dyn.length; i++) {
    list.push({
      username: dyn[i].username,
      source: 'dynamic',
      createdBy: dyn[i].createdBy || '',
      createdAt: dyn[i].createdAt || '',
    });
  }
  return list;
}

function handleAddDynamicAdmin(username, password, actor) {
  const cleanUser = String(username || '').trim();
  const cleanPass = String(password || '');
  if (!cleanUser) return { ok: false, status: 400, message: '请填写管理员用户名' };
  if (!/^[a-zA-Z0-9._\-\u4e00-\u9fa5]{2,32}$/.test(cleanUser)) {
    return { ok: false, status: 400, message: '用户名需为 2-32 位中英文、数字或 ._ -' };
  }
  if (cleanPass.length < 6) return { ok: false, status: 400, message: '密码至少需要 6 位字符' };
  if (hasBuiltinAdmin(cleanUser)) {
    return { ok: false, status: 409, message: '管理员「' + cleanUser + '」已存在' };
  }
  const entry = {
    username: cleanUser,
    passwordHash: hashDynamicPassword(cleanPass),
    createdBy: actor,
    createdAt: new Date().toISOString(),
  };
  const res = addAdminRaw(entry);
  if (!res.ok) return res;
  return {
    ok: true,
    admin: {
      username: entry.username,
      source: 'dynamic',
      createdBy: entry.createdBy,
      createdAt: entry.createdAt,
    },
    message: '已新增管理员「' + entry.username + '」',
  };
}

// ==================== 数据校验 ====================

function isValidStartDate(value) {
  if (value === '0') return true;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!match) return false;
  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);
  if (year < 1900 || year > 2199 || month < 1 || month > 12) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function validateRecordInput(payload) {
  const errors = {};
  const name = String(payload && payload.name !== undefined ? payload.name : '').trim();
  if (!name) errors.name = '请填写 Name/称号';

  const wechat = String(payload && payload.wechat !== undefined ? payload.wechat : '').trim();
  const phone = String(payload && payload.phone !== undefined ? payload.phone : '').trim();

  const plan = String(payload && payload.plan !== undefined ? payload.plan : '').trim();
  if (ALLOWED_PLANS.indexOf(plan) === -1) {
    errors.plan = '购买方案请五选一：Claude / Gemini / ChatGPT / Grok / TBD';
  }

  let planDetail = String(
    payload && payload.planDetail !== undefined ? payload.planDetail : ''
  ).trim();
  if (plan === 'Grok' && planDetail === 'Preimum') {
    planDetail = 'Premium';
  }
  if (ALLOWED_PLANS.indexOf(plan) !== -1) {
    const allowedDetails = PLAN_OPTIONS_MAP[plan] || [];
    if (plan === 'TBD') {
      if (planDetail.length > 300) errors.planDetail = 'TBD 备注最多 300 个字符';
    } else if (allowedDetails.indexOf(planDetail) === -1) {
      errors.planDetail = '请选择 ' + plan + ' 的具体计划（' + allowedDetails.join(' / ') + '）';
    }
  }

  let price = 0;
  const rawPrice = payload ? payload.price : '';
  if (rawPrice === '' || rawPrice === null || rawPrice === undefined) {
    errors.price = '请填写方案价格（不确定先填 0）';
  } else {
    const parsed = Number(rawPrice);
    if (!isFinite(parsed) || parsed < 0) {
      errors.price = '方案价格需为大于或等于 0 的数字';
    } else {
      price = Math.round(parsed * 100) / 100;
    }
  }

  const currency = String(payload && payload.currency !== undefined ? payload.currency : '')
    .trim()
    .toUpperCase();
  if (!currency) errors.currency = '请填写币种（如 CNY / USD / SGD）';

  const paid = String(payload && payload.paid !== undefined ? payload.paid : '').trim();
  if (ALLOWED_YES_NO.indexOf(paid) === -1) errors.paid = '是否支付请选择「是」或「否」';

  const delivered = String(payload && payload.delivered !== undefined ? payload.delivered : '').trim();
  if (ALLOWED_YES_NO.indexOf(delivered) === -1) errors.delivered = '是否交付请选择「是」或「否」';

  let deliveryEmail = '';
  let accountStatus = '';
  if (delivered === '是') {
    deliveryEmail = String(
      payload && payload.deliveryEmail !== undefined ? payload.deliveryEmail : ''
    ).trim();
    if (!deliveryEmail) {
      errors.deliveryEmail = '已交付时，交付号邮箱为必填项';
    } else if (deliveryEmail.length > 160 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(deliveryEmail)) {
      errors.deliveryEmail = '请输入有效的交付号邮箱地址';
    }

    accountStatus = String(
      payload && payload.accountStatus !== undefined ? payload.accountStatus : ''
    )
      .trim()
      .toUpperCase();
    if (ALLOWED_ACCOUNT_STATUS.indexOf(accountStatus) === -1) {
      errors.accountStatus = '已交付时，账号状态必须选择 ON 或 OFF';
    }
  }

  const startDate = String(payload && payload.startDate !== undefined ? payload.startDate : '').trim();
  if (!startDate) {
    errors.startDate = '请填写方案开始时间（DD/MM/YYYY 或 0）';
  } else if (!isValidStartDate(startDate)) {
    errors.startDate = '日期格式需为 DD/MM/YYYY（如 09/12/2026），不确定请填 0';
  }

  const nextRenewalDate = String(
    payload && payload.nextRenewalDate !== undefined ? payload.nextRenewalDate : ''
  ).trim();
  if (!nextRenewalDate) {
    errors.nextRenewalDate = '请填写下次续费时间（DD/MM/YYYY 或 0）';
  } else if (!isValidStartDate(nextRenewalDate)) {
    errors.nextRenewalDate = '下次续费时间格式需为 DD/MM/YYYY（如 09/01/2027），不确定请填 0';
  }

  const keys = Object.keys(errors);
  if (keys.length > 0) {
    return { ok: false, errors: errors, message: errors[keys[0]] };
  }

  return {
    ok: true,
    data: {
      name: name,
      wechat: wechat,
      phone: phone,
      plan: plan,
      planDetail: planDetail,
      price: price,
      currency: currency,
      paid: paid,
      delivered: delivered,
      deliveryEmail: deliveryEmail,
      accountStatus: accountStatus,
      startDate: startDate,
      nextRenewalDate: nextRenewalDate,
    },
  };
}

function generateRecordId() {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase();
  return 'GS-' + stamp + '-' + rand;
}

// ==================== 表格读写与自动迁移 ====================

function styleHeaderRow(sheet, headers) {
  const headerRange = sheet.getRange(1, 1, 1, headers.length);
  headerRange.setValues([headers]);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#153B2E');
  headerRange.setFontColor('#FFFDF8');
  sheet.setFrozenRows(1);
}

function ensureRecordsSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(RECORDS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(RECORDS_SHEET_NAME);
  }
  const lastCol = RECORD_HEADERS.length;
  let firstRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];

  // 自动无损迁移 1：旧 13 列表（F1 === 方案价格）-> 在 E 列后插入「具体计划」
  if (String(firstRow[0] || '') === 'ID' && String(firstRow[5] || '') === '方案价格') {
    sheet.insertColumnAfter(5);
    firstRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  }

  // 自动无损迁移 2：旧 14 列表（K1 === 方案开始时间）-> 插入「交付号邮箱」「账号状态」与「下次续费时间」
  if (String(firstRow[0] || '') === 'ID' && String(firstRow[10] || '') === '方案开始时间') {
    sheet.insertColumnsAfter(10, 2); // K: 交付号邮箱, L: 账号状态 (原 K 移至 M)
    sheet.insertColumnAfter(13); // N: 下次续费时间 (原 L/M/N 移至 O/P/Q)
    styleHeaderRow(sheet, RECORD_HEADERS);
    return sheet;
  }

  if (
    String(firstRow[0] || '') !== RECORD_HEADERS[0] ||
    String(firstRow[10] || '') !== RECORD_HEADERS[10] ||
    String(firstRow[13] || '') !== RECORD_HEADERS[13] ||
    String(firstRow[lastCol - 1] || '') !== RECORD_HEADERS[lastCol - 1]
  ) {
    styleHeaderRow(sheet, RECORD_HEADERS);
  }
  return sheet;
}

function ensureSheet(name, headers) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
  }
  const lastCol = headers.length;
  const firstRow = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  if (
    String(firstRow[0] || '') !== headers[0] ||
    String(firstRow[lastCol - 1] || '') !== headers[lastCol - 1]
  ) {
    styleHeaderRow(sheet, headers);
  }
  return sheet;
}

function formatCellAsText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    const dd = ('0' + value.getDate()).slice(-2);
    const mm = ('0' + (value.getMonth() + 1)).slice(-2);
    const yyyy = value.getFullYear();
    return dd + '/' + mm + '/' + yyyy;
  }
  return String(value);
}

function rowToRecord(row) {
  const priceNum = Number(row[6]);
  return {
    id: formatCellAsText(row[0]).trim(),
    name: formatCellAsText(row[1]),
    wechat: formatCellAsText(row[2]),
    phone: formatCellAsText(row[3]),
    plan: formatCellAsText(row[4]) || 'TBD',
    planDetail: formatCellAsText(row[5]),
    price: isFinite(priceNum) ? priceNum : 0,
    currency: formatCellAsText(row[7]) || 'CNY',
    paid: formatCellAsText(row[8]) || '否',
    delivered: formatCellAsText(row[9]) || '否',
    deliveryEmail: formatCellAsText(row[10]),
    accountStatus: formatCellAsText(row[11]),
    startDate: formatCellAsText(row[12]) || '0',
    nextRenewalDate: formatCellAsText(row[13]) || '0',
    createdAt: formatCellAsText(row[14]),
    updatedAt: formatCellAsText(row[15]),
    updatedBy: formatCellAsText(row[16]),
  };
}

function recordToRow(r) {
  return [
    String(r.id || ''),
    String(r.name || ''),
    String(r.wechat || ''),
    String(r.phone || ''),
    String(r.plan || 'TBD'),
    String(r.planDetail || ''),
    Number(r.price) || 0,
    String(r.currency || 'CNY'),
    String(r.paid || '否'),
    String(r.delivered || '否'),
    String(r.deliveryEmail || ''),
    String(r.accountStatus || ''),
    String(r.startDate || '0'),
    String(r.nextRenewalDate || '0'),
    String(r.createdAt || ''),
    String(r.updatedAt || ''),
    String(r.updatedBy || ''),
  ];
}

function writeRecordRow(sheet, rowIndex, record) {
  const range = sheet.getRange(rowIndex, 1, 1, RECORD_HEADERS.length);
  const formats = [
    ['@', '@', '@', '@', '@', '@', '0.##', '@', '@', '@', '@', '@', '@', '@', '@', '@', '@'],
  ];
  range.setNumberFormats(formats);
  range.setValues([recordToRow(record)]);
}

function listRecords() {
  const sheet = ensureRecordsSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, RECORD_HEADERS.length).getValues();
  const list = [];
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim()) {
      list.push(rowToRecord(rows[i]));
    }
  }
  return list;
}

function createRecordRow(record) {
  const sheet = ensureRecordsSheet();
  const nextRow = Math.max(sheet.getLastRow() + 1, 2);
  writeRecordRow(sheet, nextRow, record);
  return record;
}

function updateRecord(id, data, expectedUpdatedAt, actor) {
  const sheet = ensureRecordsSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return { ok: false, status: 404, message: '未找到该条记录。' };
  }
  const rows = sheet.getRange(2, 1, lastRow - 1, RECORD_HEADERS.length).getValues();
  let foundIdx = -1;
  for (let i = 0; i < rows.length; i++) {
    if (String(rows[i][0] || '').trim() === String(id || '').trim()) {
      foundIdx = i;
      break;
    }
  }
  if (foundIdx === -1) {
    return { ok: false, status: 404, message: '未找到该条记录。' };
  }

  const existing = rowToRecord(rows[foundIdx]);
  if (expectedUpdatedAt && existing.updatedAt && existing.updatedAt !== expectedUpdatedAt) {
    return {
      ok: false,
      status: 409,
      code: 'CONFLICT',
      currentRecord: existing,
      message:
        '该记录已被其他管理员更新' +
        (existing.updatedBy ? '（操作人：' + existing.updatedBy + '）' : '') +
        '，请加载最新数据后再修改。',
    };
  }

  const updated = {
    id: existing.id,
    name: data.name,
    wechat: data.wechat,
    phone: data.phone,
    plan: data.plan,
    planDetail: data.planDetail,
    price: Number(data.price) || 0,
    currency: data.currency,
    paid: data.paid,
    delivered: data.delivered,
    deliveryEmail: data.deliveryEmail,
    accountStatus: data.accountStatus,
    startDate: data.startDate,
    nextRenewalDate: data.nextRenewalDate,
    createdAt: existing.createdAt,
    updatedAt: new Date().toISOString(),
    updatedBy: actor || existing.updatedBy || '',
  };

  writeRecordRow(sheet, foundIdx + 2, updated);
  return { ok: true, record: updated, message: '已保存对「' + updated.name + '」的修改' };
}

function deleteRecord(id) {
  const sheet = ensureRecordsSheet();
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return false;
  const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  for (let i = 0; i < ids.length; i++) {
    if (String(ids[i][0] || '').trim() === String(id || '').trim()) {
      sheet.deleteRow(i + 2);
      return true;
    }
  }
  return false;
}

function listDynamicAdminsRaw() {
  const sheet = ensureSheet(ADMINS_SHEET_NAME, ADMIN_HEADERS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, ADMIN_HEADERS.length).getValues();
  const admins = [];
  for (let i = 0; i < rows.length; i++) {
    const username = formatCellAsText(rows[i][0]).trim();
    if (username) {
      admins.push({
        username: username,
        passwordHash: formatCellAsText(rows[i][1]).trim(),
        createdBy: formatCellAsText(rows[i][2]).trim(),
        createdAt: formatCellAsText(rows[i][3]).trim(),
      });
    }
  }
  return admins;
}

function addAdminRaw(admin) {
  const sheet = ensureSheet(ADMINS_SHEET_NAME, ADMIN_HEADERS);
  const existing = listDynamicAdminsRaw();
  const targetLower = String(admin.username || '').trim().toLowerCase();
  for (let i = 0; i < existing.length; i++) {
    if (existing[i].username.toLowerCase() === targetLower) {
      return { ok: false, status: 409, message: '管理员「' + admin.username + '」已存在' };
    }
  }
  const nextRow = Math.max(sheet.getLastRow() + 1, 2);
  const range = sheet.getRange(nextRow, 1, 1, ADMIN_HEADERS.length);
  range.setNumberFormats([['@', '@', '@', '@']]);
  range.setValues([[admin.username, admin.passwordHash, admin.createdBy || '', admin.createdAt]]);
  return { ok: true, admin: admin };
}

function removeAdmin(username) {
  const sheet = ensureSheet(ADMINS_SHEET_NAME, ADMIN_HEADERS);
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return false;
  const names = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
  const targetLower = String(username || '').trim().toLowerCase();
  for (let i = 0; i < names.length; i++) {
    if (String(names[i][0] || '').trim().toLowerCase() === targetLower) {
      sheet.deleteRow(i + 2);
      return true;
    }
  }
  return false;
}
