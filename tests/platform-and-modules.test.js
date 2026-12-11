const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

test('modules: list catalog, enable, disable, reject unknown ids', async () => {
  const { as, makeOrg } = setup();
  await makeOrg('admin', 'Shop One', 'shop');
  const list = await as('admin').get('/modules');
  assert.equal(list.status, 200);
  assert.ok(list.body.modules.length >= 8);
  assert.ok(list.body.modules.every((m) => m.enabled === false));

  assert.equal((await as('admin').put('/modules/inventory_and_sales', { enabled: true })).status, 200);
  assert.deepEqual((await as('admin').get('/me')).body.organization.modules, ['inventory_and_sales']);
  assert.equal((await as('admin').put('/modules/inventory_and_sales', { enabled: false })).status, 200);
  assert.deepEqual((await as('admin').get('/me')).body.organization.modules, []);

  assert.equal((await as('admin').put('/modules/not_a_module', { enabled: true })).status, 404);
  assert.equal((await as('admin').put('/modules/__proto__', { enabled: true })).status, 404);
  assert.equal((await as('admin').put('/modules/attendance', { enabled: 'yes' })).status, 400);
});

test('platform admins list and suspend organizations; the suspension locks users out', async () => {
  const { as, makeOrg, store } = setup();
  const orgId = await makeOrg('admin', 'Victim Org');
  await store.set('platformAdmins/root', { role: 'super_admin' });
  await store.set('platformAdmins/biller', { role: 'billing_admin' });

  const list = await as('root').get('/platform/organizations');
  assert.equal(list.status, 200);
  assert.equal(list.body.organizations[0].name, 'Victim Org');
  assert.equal(list.body.organizations[0].members, undefined);

  // Billing admins can look but cannot suspend.
  assert.equal((await as('biller').get('/platform/organizations')).status, 200);
  assert.equal((await as('biller').patch(`/platform/organizations/${orgId}`, { status: 'suspended' })).status, 403);

  assert.equal((await as('root').patch(`/platform/organizations/${orgId}`, { status: 'suspended' })).status, 200);
  const locked = await as('admin').get('/organization');
  assert.equal(locked.status, 403);
  assert.equal(locked.body.error.code, 'ORG_SUSPENDED');
  assert.equal((await as('admin').get('/me')).body.state, 'org_suspended');

  assert.equal((await as('root').patch(`/platform/organizations/${orgId}`, { status: 'active' })).status, 200);
  assert.equal((await as('admin').get('/organization')).status, 200);

  const platformLogs = await store.list('platformAuditLogs');
  assert.equal(platformLogs.length, 2);
});

test('platform admins have no organization data access by default', async () => {
  const { as, makeOrg, store } = setup();
  await makeOrg('admin', 'Private Org');
  await store.set('platformAdmins/root', { role: 'super_admin' });
  const res = await as('root').get('/members');
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'NO_ORGANIZATION');
});

test('platform: unknown org is 404, bad status is 400', async () => {
  const { as, store } = setup();
  await store.set('platformAdmins/root', { role: 'super_admin' });
  assert.equal((await as('root').patch('/platform/organizations/missing', { status: 'suspended' })).status, 404);
  assert.equal((await as('root').patch('/platform/organizations/missing', { status: 'deleted' })).status, 400);
});

test('every change is audited with who did it', async () => {
  const { as, makeOrg, invite } = setup();
  await makeOrg('admin');
  const staff = await invite('admin', 's@x.example', 'staff');
  await as('admin').patch(`/members/${staff}`, { roleId: 'viewer' });
  await as('admin').put('/modules/attendance', { enabled: true });
  const entries = (await as('admin').get('/audit-logs?limit=100')).body.entries;
  const actions = entries.map((e) => e.action);
  for (const expected of ['organization.created', 'member.invited', 'member.updated', 'module.enabled']) {
    assert.ok(actions.includes(expected), `missing ${expected}`);
  }
  assert.ok(entries.every((e) => e.actorUid === 'admin'));
});

test('a failed invite does not leave an orphan sign-in account', async () => {
  const { as, makeOrg, store, auth } = setup();
  const orgId = await makeOrg('admin');
  // The sign-in account gets created first; then the database write fails.
  const original = store.transaction.bind(store);
  store.transaction = async () => { throw new Error('simulated outage'); };
  const res = await as('admin').post('/members', { email: 'ghost@x.example', displayName: 'G', roleId: 'staff' });
  store.transaction = original;
  assert.equal(res.status, 500);
  assert.equal(res.body.error.message, 'Something went wrong.'); // no internal details leak
  assert.equal([...auth.users.values()].some((u) => u.email === 'ghost@x.example'), false);
  assert.equal((await store.list(`organizations/${orgId}/members`)).length, 1);
});

// ---- invite emails ----
const { FirebaseAuth } = require('../src/auth/firebaseAuth');

test('inviting a member sends the setup email and still returns the backup link', async () => {
  const c = setup();
  await c.makeOrg('alice');
  const res = await c.as('alice').post('/members', { email: 'New@Example.com', displayName: 'New Person', roleId: 'staff' });
  assert.equal(res.status, 201);
  assert.equal(res.body.emailSent, true);
  assert.ok(res.body.passwordSetupLink);
  assert.deepEqual(c.auth.sentEmails, ['new@example.com']);
});

test('if email sending fails the invite still succeeds and says so', async () => {
  const c = setup();
  await c.makeOrg('alice');
  c.auth.emailsWork = false;
  const res = await c.as('alice').post('/members', { email: 'x@example.com', displayName: 'X', roleId: 'staff' });
  assert.equal(res.status, 201);
  assert.equal(res.body.emailSent, false);
  assert.ok(res.body.passwordSetupLink);
});

test('FirebaseAuth email sender calls Firebase correctly and never throws', async () => {
  const calls = [];
  const ok = new FirebaseAuth({}, { webApiKey: 'KEY1', fetchImpl: async (url, opts) => { calls.push({ url, body: JSON.parse(opts.body) }); return { ok: true }; } });
  assert.equal(await ok.sendPasswordSetupEmail('a@b.co'), true);
  assert.match(calls[0].url, /^https:\/\/identitytoolkit\.googleapis\.com\/v1\/accounts:sendOobCode\?key=KEY1$/);
  assert.deepEqual(calls[0].body, { requestType: 'PASSWORD_RESET', email: 'a@b.co' });
  const rejected = new FirebaseAuth({}, { webApiKey: 'K', fetchImpl: async () => ({ ok: false }) });
  assert.equal(await rejected.sendPasswordSetupEmail('a@b.co'), false);
  const broken = new FirebaseAuth({}, { webApiKey: 'K', fetchImpl: async () => { throw new Error('network'); } });
  assert.equal(await broken.sendPasswordSetupEmail('a@b.co'), false);
  assert.equal(await new FirebaseAuth({}, { fetchImpl: async () => { throw new Error('should not be called'); } }).sendPasswordSetupEmail('a@b.co'), false);
});

test('platform overview counts customers, plans and income without exposing records', async () => {
  const { setup } = require('./helpers');
  const t = setup();
  const a = await t.makeOrg('o1');
  const b = await t.makeOrg('o2');
  await t.makeOrg('o3');
  await t.store.set('platformAdmins/root', { role: 'super_admin' });
  await t.store.update(`organizations/${a}`, { plan: { id: 'pro', expiresAt: new Date(Date.now() + 3 * 86400000).toISOString() } });
  await t.store.update(`organizations/${b}`, { status: 'suspended', plan: { id: 'free', expiresAt: null } });
  await t.store.set('paymentIntents/x1', { orgId: a, planId: 'pro', amountKobo: 1500000, status: 'paid', paidAt: new Date().toISOString() });
  await t.store.set('paymentIntents/x2', { orgId: a, planId: 'pro', amountKobo: 1500000, status: 'pending' });
  const res = await t.as('root').get('/platform/overview');
  assert.equal(res.status, 200);
  const { totals, money } = res.body;
  assert.equal(totals.organizations, 3);
  assert.equal(totals.paying, 1);
  assert.equal(totals.suspended, 1);
  assert.equal(totals.onTrial, 1);
  assert.equal(totals.expiringSoon, 1);
  assert.equal(totals.unfinishedCheckouts, 1);
  assert.equal(money.mrrKobo, 1500000);
  assert.equal(money.collectedKobo, 1500000);
  assert.equal(res.body.incomeByMonth.at(-1).count, 15000);
  assert.equal(res.body.signupsByMonth.at(-1).count, 3);
  assert.equal(JSON.stringify(res.body).includes('@'), false); // no emails or member details
  assert.equal((await t.as('o1').get('/platform/overview')).status, 403);
});
