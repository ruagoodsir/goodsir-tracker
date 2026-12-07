const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const { loadEnv } = require('./lib/env');
const { AuthManager, hashPassword, validateNewAdminInput } = require('./lib/auth');
const { createStore } = require('./lib/storeFactory');
const { validateRecordInput } = require('./lib/validation');

loadEnv();

const PUBLIC_DIR = path.join(__dirname, 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(Object.assign(new Error('请求体过大'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Object.assign(new Error('JSON 格式解析失败'), { statusCode: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(req, res, pathname) {
  let cleanPath = pathname === '/' ? '/index.html' : pathname;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const resolved = path.resolve(PUBLIC_DIR, `.${cleanPath}`);
  if (!resolved.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  const cacheControl =
    ext === '.html' || ext === '.css' || ext === '.js' ? 'no-cache' : 'public, max-age=3600';

  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(500);
      res.end('Internal Server Error');
      return;
    }
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
    });
    res.end(data);
  });
}

function createApp(options = {}) {
  const auth = new AuthManager({
    accountsEnv: options.adminAccounts ?? process.env.ADMIN_ACCOUNTS,
    username: options.adminUsername ?? process.env.ADMIN_USERNAME,
    password: options.adminPassword ?? process.env.ADMIN_PASSWORD,
    secret: options.sessionSecret ?? process.env.SESSION_SECRET,
  });

  const store = options.store || createStore(options.storeOptions || {});

  async function safeListDynamicAdmins() {
    if (typeof store.listAdmins !== 'function') return [];
    try {
      return await store.listAdmins();
    } catch (err) {
      console.error('[GoodSir] 读取动态管理员列表失败:', err.message);
      return [];
    }
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;
    const method = req.method || 'GET';

    try {
      // --- Auth Endpoints ---
      if (pathname === '/api/auth/me' && method === 'GET') {
        const dynamicAdmins = await safeListDynamicAdmins();
        const session = auth.getSessionFromRequest(req, dynamicAdmins);
        if (!session) {
          return sendJson(res, 200, { authenticated: false });
        }
        return sendJson(res, 200, {
          authenticated: true,
          user: { username: session.username },
          storage: store.getStatus(),
        });
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const { username = '', password = '' } = body;
        const dynamicAdmins = await safeListDynamicAdmins();
        const matched = auth.verifyCredentials(username, password, dynamicAdmins);
        if (!matched) {
          return sendJson(res, 401, {
            ok: false,
            message: '账号或密码错误，请重新输入。',
          });
        }
        const token = auth.createToken(matched.username);
        return sendJson(
          res,
          200,
          {
            ok: true,
            user: { username: matched.username },
            storage: store.getStatus(),
            message: `登录成功，欢迎 ${matched.username}`,
          },
          { 'Set-Cookie': auth.buildSetCookieHeader(token) }
        );
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        return sendJson(
          res,
          200,
          { ok: true, message: '已退出登录' },
          { 'Set-Cookie': auth.buildClearCookieHeader() }
        );
      }

      // --- Protected API Endpoints ---
      if (pathname.startsWith('/api/')) {
        const dynamicAdmins = await safeListDynamicAdmins();
        const session = auth.getSessionFromRequest(req, dynamicAdmins);
        if (!session) {
          return sendJson(res, 401, {
            ok: false,
            message: '请先登录管理员账号。',
          });
        }

        if (pathname === '/api/status' && method === 'GET') {
          return sendJson(res, 200, {
            ok: true,
            user: { username: session.username },
            storage: store.getStatus(),
          });
        }

        // --- Admin Accounts Management ---
        if (pathname === '/api/admins' && method === 'GET') {
          const envList = auth.getEnvAccountList();
          const dynList = dynamicAdmins.map((a) => ({
            username: a.username,
            source: 'dynamic',
            createdBy: a.createdBy || '',
            createdAt: a.createdAt || '',
          }));
          return sendJson(res, 200, {
            ok: true,
            admins: [...envList, ...dynList],
            currentUser: session.username,
          });
        }

        if (pathname === '/api/admins' && method === 'POST') {
          const body = await readJsonBody(req);
          const validated = validateNewAdminInput(body.username, body.password);
          if (!validated.ok) {
            return sendJson(res, 400, { ok: false, message: validated.message });
          }
          if (auth.hasEnvUsername(validated.username)) {
            return sendJson(res, 409, {
              ok: false,
              message: `管理员「${validated.username}」已存在`,
            });
          }
          const created = await store.addAdmin({
            username: validated.username,
            passwordHash: hashPassword(validated.password),
            createdBy: session.username,
          });
          return sendJson(res, 201, {
            ok: true,
            admin: {
              username: created.username,
              source: 'dynamic',
              createdBy: created.createdBy,
              createdAt: created.createdAt,
            },
            message: `已新增管理员「${created.username}」`,
          });
        }

        const adminMatch = /^\/api\/admins\/([^/]+)$/.exec(pathname);
        if (adminMatch && method === 'DELETE') {
          const targetUser = decodeURIComponent(adminMatch[1]).trim();
          if (targetUser.toLowerCase() === session.username.toLowerCase()) {
            return sendJson(res, 400, { ok: false, message: '不能删除当前正在登录的管理员账号' });
          }
          if (auth.hasEnvUsername(targetUser)) {
            return sendJson(res, 400, {
              ok: false,
              message: '该账号来自 .env 系统配置，如需修改请直接编辑 .env 文件',
            });
          }
          const removed = await store.removeAdmin(targetUser);
          if (!removed) {
            return sendJson(res, 404, { ok: false, message: '未找到该管理员账号' });
          }
          return sendJson(res, 200, {
            ok: true,
            username: targetUser,
            message: `已移除管理员「${targetUser}」`,
          });
        }

        // --- Purchase Records CRUD ---
        if (pathname === '/api/records' && method === 'GET') {
          const records = await store.list();
          return sendJson(res, 200, {
            ok: true,
            records,
            storage: store.getStatus(),
            serverTime: new Date().toISOString(),
          });
        }

        if (pathname === '/api/records' && method === 'POST') {
          const body = await readJsonBody(req);
          const validated = validateRecordInput(body);
          if (!validated.ok) {
            return sendJson(res, 400, {
              ok: false,
              message: validated.message,
              errors: validated.errors,
            });
          }
          const created = await store.create(validated.data, { actor: session.username });
          return sendJson(res, 201, {
            ok: true,
            record: created,
            message: `已登记「${created.name}」`,
          });
        }

        const recordIdMatch = /^\/api\/records\/([^/]+)$/.exec(pathname);
        if (recordIdMatch) {
          const id = decodeURIComponent(recordIdMatch[1]);

          if (method === 'PUT') {
            const body = await readJsonBody(req);
            const validated = validateRecordInput(body);
            if (!validated.ok) {
              return sendJson(res, 400, {
                ok: false,
                message: validated.message,
                errors: validated.errors,
              });
            }
            const expectedUpdatedAt =
              typeof body.expectedUpdatedAt === 'string' && body.expectedUpdatedAt.trim()
                ? body.expectedUpdatedAt.trim()
                : null;
            const updated = await store.update(id, validated.data, {
              expectedUpdatedAt,
              actor: session.username,
            });
            if (!updated) {
              return sendJson(res, 404, {
                ok: false,
                message: '未找到该条记录。',
              });
            }
            return sendJson(res, 200, {
              ok: true,
              record: updated,
              message: `已保存对「${updated.name}」的修改`,
            });
          }

          if (method === 'DELETE') {
            const removed = await store.remove(id);
            if (!removed) {
              return sendJson(res, 404, {
                ok: false,
                message: '未找到该条记录。',
              });
            }
            return sendJson(res, 200, {
              ok: true,
              id,
              message: '已删除该条记录',
            });
          }
        }

        return sendJson(res, 404, { ok: false, message: '未知接口路径' });
      }

      // --- Static Assets ---
      if (method === 'GET' || method === 'HEAD') {
        return serveStaticFile(req, res, pathname);
      }

      res.writeHead(405);
      res.end('Method Not Allowed');
    } catch (err) {
      const status = err.statusCode || 500;
      if (status !== 409) {
        console.error('[GoodSir Server Error]', err);
      }
      const payload = {
        ok: false,
        message: err.message || '服务器错误，请稍后重试。',
      };
      if (err.code) payload.code = err.code;
      if (err.currentRecord) payload.currentRecord = err.currentRecord;
      sendJson(res, status, payload);
    }
  });

  return { server, auth, store };
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3456);
  const { server, auth, store } = createApp();
  server.listen(port, () => {
    const status = store.getStatus();
    const adminNames = auth.envAccounts.map((a) => a.username).join(', ');
    console.log('');
    console.log('🎩 ===============================================');
    console.log('   GoodSir Tracker · 好先生 已启动');
    console.log(`   访问地址: http://localhost:${port}`);
    console.log(`   存储模式: ${status.label}`);
    console.log(`   内置管理员: ${adminNames}`);
    console.log('🎩 ===============================================');
    console.log('');
  });
}

module.exports = { createApp };
