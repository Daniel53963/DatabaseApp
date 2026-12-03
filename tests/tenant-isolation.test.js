const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

// Two completely separate organizations, each with an admin and a staff member.
async function twoOrgs() {
  const ctx = setup();
  const orgA = await ctx.makeOrg('adminA', 'Org A', 'school');
  const orgB = await ctx.makeOrg('adminB', 'Org B', 'hospital');
  const staffA = await ctx.invite('adminA', 'staffa@a.example', 'staff');
  const staffB = await ctx.invite('adminB', 'staffb@b.example', 'staff');
  return { ...ctx, orgA, orgB, staffA, staffB };
}

test('each organization only sees its own members', async () => {
  const { as, staffA, staffB } = await twoOrgs();
  const a = (await as('adminA').get('/members')).body.members.map((m) => m.uid).sort();
  const b = (await as('adminB').get('/members')).body.members.map((m) => m.uid).sort();
  assert.deepEqual(a, ['adminA', staffA].sort());
  assert.deepEqual(b, ['adminB', staffB].sort());
});

test('an admin cannot modify a member of another organization', async () => {
  const { as, staffB, store, orgB } = await twoOrgs();
  const res = await as('adminA').patch(`/members/${staffB}`, { status: 'inactive' });
  assert.equal(res.status, 404);
  const still = await store.get(`organizations/${orgB}/members/${staffB}`);
  assert.equal(still.status, 'active');
});

test('an admin cannot edit or delete another organization roles', async () => {
  const { as } = await twoOrgs();
  const created = await as('adminB').post('/roles', { name: 'Cashier', permissions: ['records.read'] });
  const id = created.body.role.id;
  assert.equal((await as('adminA').patch(`/roles/${id}`, { name: 'Hacked' })).status, 404);
  assert.equal((await as('adminA').delete(`/roles/${id}`)).status, 404);
  const roles = (await as('adminB').get('/roles')).body.roles;
  assert.equal(roles.find((r) => r.id === id).name, 'Cashier');
});

test('a member cannot be given a role that belongs to another organization', async () => {
  const { as, staffA } = await twoOrgs();
  const foreign = await as('adminB').post('/roles', { name: 'Secret', permissions: ['records.read'] });
  const res = await as('adminA').patch(`/members/${staffA}`, { roleId: foreign.body.role.id });
  assert.equal(res.status, 400);
});

test('audit logs are separated per organization', async () => {
  const { as } = await twoOrgs();
  await as('adminA').put('/modules/attendance', { enabled: true });
  const logsB = (await as('adminB').get('/audit-logs')).body.entries;
  assert.ok(logsB.every((e) => e.action !== 'module.enabled'));
  const logsA = (await as('adminA').get('/audit-logs')).body.entries;
  assert.ok(logsA.some((e) => e.action === 'module.enabled'));
});

test('module settings are per organization', async () => {
  const { as } = await twoOrgs();
  await as('adminA').put('/modules/attendance', { enabled: true });
  const a = (await as('adminA').get('/modules')).body.modules.find((m) => m.id === 'attendance');
  const b = (await as('adminB').get('/modules')).body.modules.find((m) => m.id === 'attendance');
  assert.equal(a.enabled, true);
  assert.equal(b.enabled, false);
});

test('client-supplied organization ids are ignored or rejected everywhere', async () => {
  const { as, orgB } = await twoOrgs();
  // Smuggling another org id in a header, query string or body must not change whose data is returned.
  const withHeader = await as('adminA').get('/members').set('X-Org-Id', orgB);
  assert.ok(withHeader.body.members.every((m) => !m.email.endsWith('@b.example')));
  const withQuery = await as('adminA').get(`/members?orgId=${orgB}`);
  assert.ok(withQuery.body.members.every((m) => !m.email.endsWith('@b.example')));
  const withBody = await as('adminA').post('/members', { email: 'x@a.example', displayName: 'X', roleId: 'staff', orgId: orgB });
  assert.equal(withBody.status, 400);
  const rename = await as('adminA').patch('/organization', { name: 'Renamed', orgId: orgB });
  assert.equal(rename.status, 400);
});

test('an invited email cannot join two organizations', async () => {
  const { as } = await twoOrgs();
  const res = await as('adminB').post('/members', { email: 'staffa@a.example', displayName: 'Dup', roleId: 'staff' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'EMAIL_IN_USE');
});

test('platform admin routes are not reachable by organization admins', async () => {
  const { as, orgB } = await twoOrgs();
  assert.equal((await as('adminA').get('/platform/organizations')).status, 403);
  assert.equal((await as('adminA').patch(`/platform/organizations/${orgB}`, { status: 'suspended' })).status, 403);
});
