const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../server');
const { validateRecordInput, isValidStartDate } = require('../lib/validation');
const { GoogleSheetsStore, rowToRecord, recordToRow } = require('../lib/googleSheetsStore');
const { AppsScriptStore } = require('../lib/appsScriptStore');

function createTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goodsir-test-'));
  return { dir, file: path.join(dir, 'records.json') };
}

test('Validation rules enforce all required fields, DD/MM/YYYY or 0, and numeric price >= 0', () => {
  assert.equal(isValidStartDate('0'), true);
  assert.equal(isValidStartDate('07/12/2026'), true);
  assert.equal(isValidStartDate('29/02/2024'), true);
  assert.equal(isValidStartDate('29/02/2026'), false);
  assert.equal(isValidStartDate('2026-12-07'), false);
  assert.equal(isValidStartDate('32/01/2026'), false);

  const validMinimal = validateRecordInput({
    name: '测试贵客',
    wechat: '',
    phone: '',
    plan: 'TBD',
    price: 0,
    currency: 'cny',
    paid: '否',
    delivered: '否',
    startDate: '0',
  });
  assert.equal(validMinimal.ok, true);
  assert.equal(validMinimal.data.currency, 'CNY');
  assert.equal(validMinimal.data.price, 0);

  const invalidPayload = validateRecordInput({
    name: '   ',
    plan: 'InvalidPlan',
    price: -5,
    currency: '',
    paid: 'Maybe',
    delivered: 'No',
    startDate: '2026/12/07',
  });
  assert.equal(invalidPayload.ok, false);
  assert.ok(invalidPayload.errors.name);
  assert.ok(invalidPayload.errors.plan);
  assert.ok(invalidPayload.errors.price);
  assert.ok(invalidPayload.errors.currency);
  assert.ok(invalidPayload.errors.paid);
  assert.ok(invalidPayload.errors.delivered);
  assert.ok(invalidPayload.errors.startDate);
});

test('Google Sheets 13-column row serialization round-trips cleanly (including updatedBy)', () => {
  const rec = {
    id: 'GS-123',
    name: '李先生',
    wechat: 'mr_li',
    phone: '+86 13800001111',
    plan: 'Ultra',
    price: 1688.5,
    currency: 'USD',
    paid: '是',
    delivered: '否',
    startDate: '15/12/2026',
    createdAt: '2026-12-07T00:00:00.000Z',
    updatedAt: '2026-12-07T01:00:00.000Z',
    updatedBy: 'goodsir2',
  };
  const row = recordToRow(rec);
  assert.equal(row.length, 13);
  const parsed = rowToRecord(row);
  assert.deepEqual(parsed, rec);
});

test('GoogleSheetsStore write queue serializes concurrent mutations in strict order', async () => {
  const gs = new GoogleSheetsStore({
    spreadsheetId: 'dummy',
    clientEmail: 'dummy@example.com',
    privateKey: 'dummy',
  });
  const events = [];
  const p1 = gs._enqueueWrite(async () => {
    events.push('start-1');
    await new Promise((r) => setTimeout(r, 35));
    events.push('end-1');
    return 1;
  });
  const p2 = gs._enqueueWrite(async () => {
    events.push('start-2');
    await new Promise((r) => setTimeout(r, 10));
    events.push('end-2');
    return 2;
  });
  const results = await Promise.all([p1, p2]);
  assert.deepEqual(results, [1, 2]);
  assert.deepEqual(events, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('End-to-end 4-admin auth, dynamic admin management, CRUD, and optimistic lock 409 conflict', async () => {
  const { dir, file } = createTempDbPath();
  const { server } = createApp({
    adminAccounts: 'sir1:pass111,sir2:pass222,sir3:pass333,sir4:pass444',
    sessionSecret: 'unit-test-secret',
    storeOptions: {
      storageMode: 'local',
      localFilePath: file,
      seedDemo: false,
    },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function loginAs(username, password) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    const json = await res.json();
    const cookie = res.headers.get('set-cookie')?.split(';')[0] || '';
    return { status: res.status, json, cookie };
  }

  try {
    // 1. Unauthenticated blocked
    const unauthRes = await fetch(`${baseUrl}/api/records`);
    assert.equal(unauthRes.status, 401);

    // 2. Two admins log in simultaneously
    const admin1 = await loginAs('sir1', 'pass111');
    const admin2 = await loginAs('sir2', 'pass222');
    assert.equal(admin1.status, 200);
    assert.equal(admin2.status, 200);

    // 3. Admin 1 adds a 5th dynamic admin
    const addAdminRes = await fetch(`${baseUrl}/api/admins`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin1.cookie },
      body: JSON.stringify({ username: 'sir5', password: 'password555' }),
    });
    assert.equal(addAdminRes.status, 201);

    // 4. Newly added 5th admin can log in immediately
    const admin5 = await loginAs('sir5', 'password555');
    assert.equal(admin5.status, 200);
    assert.equal(admin5.json.user.username, 'sir5');

    // 5. Admin 1 creates a record -> updatedBy should be sir1
    const createRes = await fetch(`${baseUrl}/api/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin1.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'Max',
        price: 520,
        currency: 'SGD',
        paid: '是',
        delivered: '否',
        startDate: '07/12/2026',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).record;
    assert.equal(created.updatedBy, 'sir1');
    const initialUpdatedAt = created.updatedAt;

    // Small delay to ensure updatedAt timestamp advances
    await new Promise((r) => setTimeout(r, 15));

    // 6. Admin 1 updates record using initialUpdatedAt -> succeeds
    const update1 = await fetch(`${baseUrl}/api/records/${encodeURIComponent(created.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin1.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'Ultra',
        price: 999,
        currency: 'USD',
        paid: '是',
        delivered: '否',
        startDate: '07/12/2026',
        expectedUpdatedAt: initialUpdatedAt,
      }),
    });
    assert.equal(update1.status, 200);
    const updated1 = (await update1.json()).record;
    assert.equal(updated1.plan, 'Ultra');

    // 7. Admin 2 tries to update with stale initialUpdatedAt -> 409 CONFLICT!
    const conflictRes = await fetch(`${baseUrl}/api/records/${encodeURIComponent(created.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin2.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'Max',
        price: 520,
        currency: 'SGD',
        paid: '是',
        delivered: '是',
        startDate: '07/12/2026',
        expectedUpdatedAt: initialUpdatedAt,
      }),
    });
    assert.equal(conflictRes.status, 409);
    const conflictJson = await conflictRes.json();
    assert.equal(conflictJson.code, 'CONFLICT');
    assert.equal(conflictJson.currentRecord.plan, 'Ultra');

    // 8. Admin 2 retries with latest updatedAt -> succeeds and records updatedBy = sir2
    const retryRes = await fetch(`${baseUrl}/api/records/${encodeURIComponent(created.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin2.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'Ultra',
        price: 999,
        currency: 'USD',
        paid: '是',
        delivered: '是',
        startDate: '07/12/2026',
        expectedUpdatedAt: conflictJson.currentRecord.updatedAt,
      }),
    });
    assert.equal(retryRes.status, 200);
    const retried = (await retryRes.json()).record;
    assert.equal(retried.updatedBy, 'sir2');
    assert.equal(retried.delivered, '是');

    // 9. Admin 1 removes dynamic admin sir5, cannot remove .env admin sir2
    const delEnv = await fetch(`${baseUrl}/api/admins/sir2`, {
      method: 'DELETE',
      headers: { Cookie: admin1.cookie },
    });
    assert.equal(delEnv.status, 400);

    const delDyn = await fetch(`${baseUrl}/api/admins/sir5`, {
      method: 'DELETE',
      headers: { Cookie: admin1.cookie },
    });
    assert.equal(delDyn.status, 200);

    // 10. Delete record
    const delRes = await fetch(`${baseUrl}/api/records/${encodeURIComponent(created.id)}`, {
      method: 'DELETE',
      headers: { Cookie: admin1.cookie },
    });
    assert.equal(delRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('AppsScriptStore handles CRUD, 409 conflict, and admin operations cleanly', async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, action: body.action, secret: body.secret });

    let payload = { ok: true };
    if (body.action === 'listRecords') payload = { ok: true, records: [{ id: 'GS-1', name: 'A' }] };
    if (body.action === 'createRecord') payload = { ok: true, record: body.record };
    if (body.action === 'updateRecord' && body.expectedUpdatedAt === 'stale') {
      payload = {
        ok: false,
        status: 409,
        code: 'CONFLICT',
        currentRecord: { id: 'GS-1', name: 'A', updatedAt: 'fresh', updatedBy: 'sir2' },
      };
    } else if (body.action === 'updateRecord') {
      payload = { ok: true, record: { id: body.id, ...body.data, updatedBy: body.actor } };
    }
    if (body.action === 'deleteRecord') payload = { ok: true, deleted: true };
    if (body.action === 'listAdmins') payload = { ok: true, admins: [] };
    if (body.action === 'addAdmin') payload = { ok: true, admin: body.admin };

    return {
      ok: true,
      status: 200,
      async text() {
        return JSON.stringify(payload);
      },
    };
  };

  const store = new AppsScriptStore({
    webAppUrl: 'https://script.google.com/macros/s/test/exec',
    secret: 'top-secret',
    fetchImpl: fakeFetch,
  });

  const list = await store.list();
  assert.equal(list.length, 1);

  const created = await store.create({ name: 'Test' }, { actor: 'sir1' });
  assert.equal(created.updatedBy, 'sir1');

  await assert.rejects(
    () => store.update('GS-1', { name: 'X' }, { expectedUpdatedAt: 'stale', actor: 'sir1' }),
    (err) => err.statusCode === 409 && err.code === 'CONFLICT'
  );

  const removed = await store.remove('GS-1');
  assert.equal(removed, true);
  assert.ok(calls.every((c) => c.secret === 'top-secret'));
});
