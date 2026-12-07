const crypto = require('node:crypto');

const COOKIE_NAME = 'goodsir_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const DEFAULT_FOUR_ADMINS = [
  { username: 'goodsir1', password: 'goodsir2026' },
  { username: 'goodsir2', password: 'goodsir2026' },
  { username: 'goodsir3', password: 'goodsir2026' },
  { username: 'goodsir4', password: 'goodsir2026' },
];

function sha256Buffer(value) {
  return crypto.createHash('sha256').update(String(value)).digest();
}

function safeEqual(a, b) {
  const bufA = sha256Buffer(a);
  const bufB = sha256Buffer(b);
  return crypto.timingSafeEqual(bufA, bufB);
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

function verifyHashedPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function parseAdminAccountsEnv(raw) {
  if (!raw || typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];

  // Optional JSON array format: [{"username":"a","password":"b"}]
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((item) => item && item.username && item.password)
          .map((item) => ({
            username: String(item.username).trim(),
            password: String(item.password),
          }))
          .filter((item) => item.username.length > 0);
      }
    } catch {
      // fall through to pair parser
    }
  }

  // Standard comma/semicolon-separated format: user1:pass1,user2:pass2,user3:pass3,user4:pass4
  const accounts = [];
  const seen = new Set();
  for (const entry of trimmed.split(/[,;\r\n]+/)) {
    const item = entry.trim();
    if (!item) continue;
    const colonIdx = item.indexOf(':');
    if (colonIdx <= 0) continue;
    const username = item.slice(0, colonIdx).trim();
    const password = item.slice(colonIdx + 1).trim();
    if (!username || !password) continue;
    const key = username.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    accounts.push({ username, password });
  }
  return accounts;
}

function parseCookies(cookieHeader) {
  const result = {};
  if (!cookieHeader) return result;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    result[key] = decodeURIComponent(val);
  }
  return result;
}

function validateNewAdminInput(username, password) {
  const cleanUser = String(username ?? '').trim();
  const cleanPass = String(password ?? '');
  if (!cleanUser) {
    return { ok: false, message: '请填写管理员用户名' };
  }
  if (!/^[a-zA-Z0-9._\-\u4e00-\u9fa5]{2,32}$/.test(cleanUser)) {
    return { ok: false, message: '用户名需为 2-32 位中英文、数字或 ._ -' };
  }
  if (cleanPass.length < 6) {
    return { ok: false, message: '密码至少需要 6 位字符' };
  }
  if (cleanPass.length > 100) {
    return { ok: false, message: '密码最多 100 位字符' };
  }
  return { ok: true, username: cleanUser, password: cleanPass };
}

class AuthManager {
  constructor({ accountsEnv, username, password, secret }) {
    const parsedMulti = parseAdminAccountsEnv(accountsEnv);
    if (parsedMulti.length > 0) {
      this.envAccounts = parsedMulti;
    } else if (username && password) {
      this.envAccounts = [{ username: String(username).trim(), password: String(password) }];
    } else {
      this.envAccounts = DEFAULT_FOUR_ADMINS.map((a) => ({ ...a }));
    }
    this.secret = secret || crypto.randomBytes(32).toString('hex');
  }

  getEnvAccountList() {
    return this.envAccounts.map((a) => ({
      username: a.username,
      source: 'env',
      createdBy: '系统配置',
      createdAt: '',
    }));
  }

  hasEnvUsername(username) {
    const target = String(username || '').trim().toLowerCase();
    return this.envAccounts.some((a) => a.username.toLowerCase() === target);
  }

  verifyCredentials(username, password, dynamicAdmins = []) {
    if (typeof username !== 'string' || typeof password !== 'string') return null;
    const cleanUser = username.trim();
    if (!cleanUser) return null;

    // 1. Check .env configured accounts
    for (const acc of this.envAccounts) {
      if (safeEqual(cleanUser.toLowerCase(), acc.username.toLowerCase())) {
        if (safeEqual(password, acc.password)) {
          return { username: acc.username, source: 'env' };
        }
        return null;
      }
    }

    // 2. Check dynamically added admin accounts (salted scrypt)
    for (const acc of dynamicAdmins) {
      if (safeEqual(cleanUser.toLowerCase(), String(acc.username || '').toLowerCase())) {
        if (verifyHashedPassword(password, acc.passwordHash)) {
          return { username: acc.username, source: 'dynamic' };
        }
        return null;
      }
    }

    return null;
  }

  createToken(username) {
    const payload = {
      u: username,
      iat: Date.now(),
      exp: Date.now() + SESSION_TTL_MS,
      n: crypto.randomBytes(8).toString('hex'),
    };
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto
      .createHmac('sha256', this.secret)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  verifyToken(token, dynamicAdmins = []) {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 2) return null;
    const [encoded, sig] = parts;
    const expectedSig = crypto
      .createHmac('sha256', this.secret)
      .update(encoded)
      .digest('base64url');
    if (!safeEqual(sig, expectedSig)) return null;
    try {
      const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
      if (!payload || typeof payload.exp !== 'number' || Date.now() > payload.exp) {
        return null;
      }
      const user = String(payload.u || '').trim();
      if (!user) return null;
      const inEnv = this.envAccounts.some((a) => safeEqual(a.username, user));
      const inDynamic = dynamicAdmins.some((a) => safeEqual(a.username, user));
      if (!inEnv && !inDynamic) return null;
      return { username: user, exp: payload.exp };
    } catch {
      return null;
    }
  }

  getSessionFromRequest(req, dynamicAdmins = []) {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE_NAME]) {
      const session = this.verifyToken(cookies[COOKIE_NAME], dynamicAdmins);
      if (session) return session;
    }
    const authHeader = req.headers.authorization || '';
    if (authHeader.startsWith('Bearer ')) {
      return this.verifyToken(authHeader.slice(7).trim(), dynamicAdmins);
    }
    return null;
  }

  buildSetCookieHeader(token) {
    const maxAgeSec = Math.floor(SESSION_TTL_MS / 1000);
    return `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSec}`;
  }

  buildClearCookieHeader() {
    return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
  }
}

module.exports = {
  AuthManager,
  COOKIE_NAME,
  DEFAULT_FOUR_ADMINS,
  hashPassword,
  verifyHashedPassword,
  parseAdminAccountsEnv,
  validateNewAdminInput,
};
