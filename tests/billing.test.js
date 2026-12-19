const test = require('node:test');
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; // valid UUID record id
const assert = require('node:assert');
const crypto = require('node:crypto');
const { setup } = require('./helpers');
const { effectivePlan, DAY } = require('../src/plans');

const SECRET = 'sk_test_unit';
const sign = (body) => crypto.createHmac('sha512', SECRET).update(body).digest('hex');

function fakePaystack({ amount, status = 'success', currency = 'NGN' } = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/transaction/initialize')) {
      const b = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ status: true, data: { authorization_url: `https://pay.test/${b.reference}`, reference: b.reference } }) };
    }
    return { ok: true, json: async () => ({ status: true, data: { status, amount: amount, currency } }) };
  };
  return { fetchImpl, calls };
}

const cfg = (extra = {}, ps = fakePaystack()) => ({ billing: { secretKey: SECRET, enforce: true, fetchImpl: ps.fetchImpl, ...extra } });

test('effectivePlan: trial, expiry and paid periods', () => {
  const now = Date.now();
  const org = { createdAt: new Date(now - 2 * DAY).toISOString() };
  assert.equal(effectivePlan(org, now).id, 'trial');
  assert.equal(effectivePlan({ createdAt: new Date(now - 20 * DAY).toISOString() }, now).id, 'free');
  assert.equal(effectivePlan({ ...org, plan: { id: 'pro', expiresAt: new Date(now + DAY).toISOString() } }, now).id, 'pro');
  const lapsed = effectivePlan({ ...org, plan: { id: 'pro', expiresAt: new Date(now - DAY).toISOString() } }, now);
  assert.equal(lapsed.id, 'free');
  assert.equal(lapsed.expired, true);
});

test('limits are enforced only when switched on, and block with 402', async () => {
  const off = setup();
  await off.makeOrg('a1');
  // free-tier org (trial over) would block, but enforcement is off
  for (let i = 0; i < 5; i += 1) await off.invite('a1', `u${i}@x.com`, 'staff');

  const on = setup(cfg());
  await on.makeOrg('b1');
  await on.store.update(`organizations/${(await on.store.get('userIndex/b1')).orgId}`, { plan: { id: 'free', expiresAt: null } });
  await on.invite('b1', 'one@x.com', 'staff');
  await on.invite('b1', 'two@x.com', 'staff'); // 3 members now (admin + 2) = free limit
  const blocked = await on.as('b1').post('/members', { email: 'three@x.com', displayName: 'T', roleId: 'staff' });
  assert.equal(blocked.status, 402);
  assert.equal(blocked.body.error.code, 'PLAN_LIMIT');
});

test('module and record limits follow the plan; upgrading lifts them', async () => {
  const t = setup(cfg());
  const orgId = await t.makeOrg('c1');
  const path = `organizations/${orgId}`;
  await t.store.update(path, { plan: { id: 'free', expiresAt: null } });
  assert.equal((await t.as('c1').put('/modules/students_and_classes', { enabled: true })).status, 200);
  const second = await t.as('c1').put('/modules/inventory_and_sales', { enabled: true });
  assert.equal(second.status, 402);
  await t.store.update(path, { plan: { id: 'pro', expiresAt: new Date(Date.now() + DAY).toISOString() } });
  assert.equal((await t.as('c1').put('/modules/inventory_and_sales', { enabled: true })).status, 200);
});

test('record quota blocks the 201st record on Free', async () => {
  const t = setup(cfg());
  const orgId = await t.makeOrg('d1');
  await t.store.update(`organizations/${orgId}`, { plan: { id: 'free', expiresAt: null } });
  await t.as('d1').put('/modules/students_and_classes', { enabled: true });
  const coll = `organizations/${orgId}/rec_students_and_classes_departments`;
  for (let i = 0; i < 200; i += 1) await t.store.set(`${coll}/${uid(i)}`, { name: `D${i}`, createdAt: new Date().toISOString() });
  const res = await t.as('d1').post('/records/students_and_classes/departments', { name: 'One too many' });
  assert.equal(res.status, 402);
});

test('GET /billing shows plan, usage and catalog', async () => {
  const t = setup(cfg());
  await t.makeOrg('e1');
  const res = await t.as('e1').get('/billing');
  assert.equal(res.status, 200);
  assert.equal(res.body.current.id, 'trial');
  assert.equal(res.body.usage.members, 1);
  assert.equal(res.body.plans.length, 5);
  assert.equal(res.body.paymentsEnabled, true);
});

test('checkout uses the server price, webhook verifies signature and upgrades once', async () => {
  const ps = fakePaystack();
  const t = setup(cfg({}, ps));
  const orgId = await t.makeOrg('f1');
  const co = await t.as('f1').post('/billing/checkout', { planId: 'pro', amountKobo: 1 }).catch((e) => e);
  assert.equal(co.status, 400); // unknown field rejected: the client cannot send its own price
  const ok = await t.as('f1').post('/billing/checkout', { planId: 'pro' });
  assert.equal(ok.status, 201);
  const sent = JSON.parse(ps.calls[0].opts.body);
  assert.equal(sent.amount, 1500000);
  const ref = ok.body.reference;

  const body = JSON.stringify({ event: 'charge.success', data: { reference: ref, amount: 1500000, currency: 'NGN' } });
  const bad = await t.api.post('/api/v1/billing/webhook').set('Content-Type', 'application/json').set('x-paystack-signature', 'nope').send(body);
  assert.equal(bad.status, 401);
  assert.equal((await t.store.get(`organizations/${orgId}`)).plan, undefined);

  const good = await t.api.post('/api/v1/billing/webhook').set('Content-Type', 'application/json').set('x-paystack-signature', sign(body)).send(body);
  assert.equal(good.status, 200);
  const first = (await t.store.get(`organizations/${orgId}`)).plan;
  assert.equal(first.id, 'pro');
  await t.api.post('/api/v1/billing/webhook').set('Content-Type', 'application/json').set('x-paystack-signature', sign(body)).send(body);
  assert.equal((await t.store.get(`organizations/${orgId}`)).plan.expiresAt, first.expiresAt); // not extended twice
});

test('webhook with a wrong amount does not upgrade', async () => {
  const t = setup(cfg());
  const orgId = await t.makeOrg('g1');
  const ok = await t.as('g1').post('/billing/checkout', { planId: 'premium' });
  const body = JSON.stringify({ event: 'charge.success', data: { reference: ok.body.reference, amount: 100, currency: 'NGN' } });
  const res = await t.api.post('/api/v1/billing/webhook').set('Content-Type', 'application/json').set('x-paystack-signature', sign(body)).send(body);
  assert.equal(res.status, 200);
  assert.equal((await t.store.get(`organizations/${orgId}`)).plan, undefined);
});

test('verify after redirect upgrades; another org cannot verify it', async () => {
  const ps = fakePaystack({ amount: 500000 });
  const t = setup(cfg({}, ps));
  await t.makeOrg('h1');
  await t.makeOrg('h2');
  const ok = await t.as('h1').post('/billing/checkout', { planId: 'basic' });
  assert.equal((await t.as('h2').post('/billing/verify', { reference: ok.body.reference })).status, 404);
  const v = await t.as('h1').post('/billing/verify', { reference: ok.body.reference });
  assert.equal(v.body.paid, true);
  assert.equal(v.body.current.id, 'basic');
});

test('only organization managers can start checkout; payments off returns 503', async () => {
  const t = setup(cfg());
  await t.makeOrg('i1');
  const staff = await t.invite('i1', 'staff@x.com', 'staff');
  assert.equal((await t.as(staff).post('/billing/checkout', { planId: 'pro' })).status, 403);
  const off = setup({ billing: { enforce: true } });
  await off.makeOrg('j1');
  assert.equal((await off.as('j1').post('/billing/checkout', { planId: 'pro' })).status, 503);
});

test('platform billing admin can set a plan; ordinary users cannot', async () => {
  const t = setup(cfg());
  const orgId = await t.makeOrg('k1');
  assert.equal((await t.as('k1').put(`/platform/organizations/${orgId}/plan`, { planId: 'pro' })).status, 403);
  await t.store.set('platformAdmins/p1', { role: 'billing_admin' });
  const res = await t.as('p1').put(`/platform/organizations/${orgId}/plan`, { planId: 'pro', days: 10 });
  assert.equal(res.status, 200);
  assert.equal((await t.store.get(`organizations/${orgId}`)).plan.id, 'pro');
});

test('CSV export: formula injection is neutralised, plan can lock it', async () => {
  const t = setup(cfg());
  const orgId = await t.makeOrg('l1');
  await t.as('l1').put('/modules/students_and_classes', { enabled: true });
  await t.as('l1').post('/records/students_and_classes/departments', { name: '=HYPERLINK("x")' });
  const csv = await t.as('l1').get('/records/students_and_classes/departments/export.csv');
  assert.equal(csv.status, 200);
  assert.match(csv.headers['content-type'], /text\/csv/);
  assert.ok(csv.text.includes(`"'=HYPERLINK(""x"")"`), csv.text);
  await t.store.update(`organizations/${orgId}`, { plan: { id: 'free', expiresAt: null } });
  assert.equal((await t.as('l1').get('/records/students_and_classes/departments/export.csv')).status, 402);
});
