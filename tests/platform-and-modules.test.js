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
