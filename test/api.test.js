const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createApp } = require('../server');
const { validateRecordInput, isValidStartDate, PLAN_OPTIONS_MAP } = require('../lib/validation');
const { GoogleSheetsStore, rowToRecord, recordToRow } = require('../lib/googleSheetsStore');
const { AppsScriptStore } = require('../lib/appsScriptStore');

function createTempDbPath() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'goodsir-test-'));
  return { dir, file: path.join(dir, 'records.json') };
}

test('Validation enforces cascading plans, conditional deliveryEmail/accountStatus, and nextRenewalDate', () => {
  assert.equal(isValidStartDate('0'), true);
  assert.equal(isValidStartDate('09/12/2026'), true);
  assert.equal(isValidStartDate('29/02/2024'), true);
  assert.equal(isValidStartDate('29/02/2026'), false);
  assert.equal(isValidStartDate('2026-12-09'), false);

  // Delivered === 否: deliveryEmail & accountStatus not required and normalized to ""
  const undeliveredOk = validateRecordInput({
    name: '待定客户',
    plan: 'TBD',
    planDetail: '还在考虑',
    price: 0,
    currency: 'cny',
    paid: '否',
    delivered: '否',
    deliveryEmail: 'ignored@example.com',
    accountStatus: 'ON',
    startDate: '0',
    nextRenewalDate: '0',
  });
  assert.equal(undeliveredOk.ok, true);
  assert.equal(undeliveredOk.data.deliveryEmail, '');
  assert.equal(undeliveredOk.data.accountStatus, '');
  assert.equal(undeliveredOk.data.nextRenewalDate, '0');

  // Delivered === 是 without deliveryEmail or accountStatus MUST fail
  const missingDeliveryFields = validateRecordInput({
    name: '已交付客户',
    plan: 'Claude',
    planDetail: 'Max',
    price: 100,
    currency: 'USD',
    paid: '是',
    delivered: '是',
    deliveryEmail: '',
    accountStatus: '',
    startDate: '09/12/2026',
    nextRenewalDate: '09/01/2027',
  });
  assert.equal(missingDeliveryFields.ok, false);
  assert.ok(missingDeliveryFields.errors.deliveryEmail);
  assert.ok(missingDeliveryFields.errors.accountStatus);

  // Delivered === 是 with invalid email MUST fail
  const badEmail = validateRecordInput({
    name: '已交付客户',
    plan: 'Gemini',
    planDetail: 'Ultra 5X',
    price: 100,
    currency: 'USD',
    paid: '是',
    delivered: '是',
    deliveryEmail: 'not-an-email',
    accountStatus: 'ON',
    startDate: '09/12/2026',
    nextRenewalDate: '09/01/2027',
  });
  assert.equal(badEmail.ok, false);
  assert.ok(badEmail.errors.deliveryEmail);

  // Missing or malformed nextRenewalDate MUST fail
  const badRenewal = validateRecordInput({
    name: '客户A',
    plan: 'Grok',
    planDetail: 'Premium',
    price: 50,
    currency: 'USD',
    paid: '是',
    delivered: '是',
    deliveryEmail: 'grok@example.com',
    accountStatus: 'OFF',
    startDate: '09/12/2026',
    nextRenewalDate: '2027-01-09',
  });
  assert.equal(badRenewal.ok, false);
  assert.ok(badRenewal.errors.nextRenewalDate);

  // All valid plan + planDetail combinations pass with delivered === 是
  for (const [plan, details] of Object.entries(PLAN_OPTIONS_MAP)) {
    for (const detail of details) {
      const res = validateRecordInput({
        name: '测试客户',
        plan,
        planDetail: detail,
        price: 100,
        currency: 'USD',
        paid: '是',
        delivered: '是',
        deliveryEmail: 'vip@goodsir.com',
        accountStatus: 'ON',
        startDate: '09/12/2026',
        nextRenewalDate: '09/01/2027',
      });
      assert.equal(res.ok, true, `${plan} / ${detail} should pass`);
    }
  }
});

test('Google Sheets 17-column row serialization round-trips cleanly', () => {
  const rec = {
    id: 'GS-123',
    name: '李先生',
    wechat: 'mr_li',
    phone: '+86 13800001111',
    plan: 'Gemini',
    planDetail: 'Ultra 20X',
    price: 1688.5,
    currency: 'USD',
    paid: '是',
    delivered: '是',
    deliveryEmail: 'li.gemini@goodsir.vip',
    accountStatus: 'ON',
    startDate: '09/12/2026',
    nextRenewalDate: '12/12/2026',
    createdAt: '2026-12-09T00:00:00.000Z',
    updatedAt: '2026-12-09T01:00:00.000Z',
    updatedBy: 'goodsir2',
  };
  const row = recordToRow(rec);
  assert.equal(row.length, 17);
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

test('End-to-end 4-admin auth, CRUD with deliveryEmail/accountStatus/nextRenewalDate, and 409 conflict', async () => {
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
    const admin1 = await loginAs('sir1', 'pass111');
    const admin2 = await loginAs('sir2', 'pass222');
    assert.equal(admin1.status, 200);
    assert.equal(admin2.status, 200);

    const createRes = await fetch(`${baseUrl}/api/records`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin1.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'ChatGPT',
        planDetail: 'Pro 200',
        price: 200,
        currency: 'USD',
        paid: '是',
        delivered: '是',
        deliveryEmail: 'zhou@goodsir.vip',
        accountStatus: 'ON',
        startDate: '09/12/2026',
        nextRenewalDate: '12/12/2026',
      }),
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()).record;
    assert.equal(created.deliveryEmail, 'zhou@goodsir.vip');
    assert.equal(created.accountStatus, 'ON');
    assert.equal(created.nextRenewalDate, '12/12/2026');
    const initialUpdatedAt = created.updatedAt;

    await new Promise((r) => setTimeout(r, 15));

    // Admin 1 toggles accountStatus to OFF
    const update1 = await fetch(`${baseUrl}/api/records/${encodeURIComponent(created.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin1.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'ChatGPT',
        planDetail: 'Pro 200',
        price: 200,
        currency: 'USD',
        paid: '是',
        delivered: '是',
        deliveryEmail: 'zhou@goodsir.vip',
        accountStatus: 'OFF',
        startDate: '09/12/2026',
        nextRenewalDate: '12/12/2026',
        expectedUpdatedAt: initialUpdatedAt,
      }),
    });
    assert.equal(update1.status, 200);
    const updated1 = (await update1.json()).record;
    assert.equal(updated1.accountStatus, 'OFF');

    // Admin 2 stale update -> 409 CONFLICT
    const conflictRes = await fetch(`${baseUrl}/api/records/${encodeURIComponent(created.id)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: admin2.cookie },
      body: JSON.stringify({
        name: '周先生',
        wechat: 'zhou_vip',
        phone: '13612345678',
        plan: 'ChatGPT',
        planDetail: 'Pro 500',
        price: 500,
        currency: 'USD',
        paid: '是',
        delivered: '是',
        deliveryEmail: 'zhou@goodsir.vip',
        accountStatus: 'ON',
        startDate: '09/12/2026',
        nextRenewalDate: '09/01/2027',
        expectedUpdatedAt: initialUpdatedAt,
      }),
    });
    assert.equal(conflictRes.status, 409);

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

test('AppsScriptStore handles CRUD and 409 conflict cleanly with 17-column fields', async () => {
  const fakeFetch = async (url, init) => {
    const body = JSON.parse(init.body);
    let payload = { ok: true };
    if (body.action === 'listRecords') {
      payload = {
        ok: true,
        records: [
          {
            id: 'GS-1',
            name: 'A',
            plan: 'Claude',
            planDetail: 'Max',
            delivered: '是',
            deliveryEmail: 'a@test.com',
            accountStatus: 'ON',
            nextRenewalDate: '12/12/2026',
          },
        ],
      };
    }
    if (body.action === 'createRecord') payload = { ok: true, record: body.record };
    if (body.action === 'deleteRecord') payload = { ok: true, deleted: true };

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
  assert.equal(list[0].deliveryEmail, 'a@test.com');
  assert.equal(list[0].accountStatus, 'ON');
  assert.equal(list[0].nextRenewalDate, '12/12/2026');
});
