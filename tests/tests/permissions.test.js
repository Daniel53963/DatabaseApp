const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

async function orgWithStaff() {
  const ctx = setup();
  await ctx.makeOrg('admin');
  const viewer = await ctx.invite('admin', 'viewer@x.example', 'viewer');
  const staff = await ctx.invite('admin', 'staff@x.example', 'staff');
  const manager = await ctx.invite('admin', 'manager@x.example', 'manager');
  return { ...ctx, viewer, staff, manager };
}

test('a viewer can read but not manage anything', async () => {
  const { as, viewer } = await orgWithStaff();
  const v = as(viewer);
  assert.equal((await v.get('/organization')).status, 200);
  assert.equal((await v.get('/modules')).status, 200);
  assert.equal((await v.get('/members')).status, 403);
  assert.equal((await v.get('/audit-logs')).status, 403);
  assert.equal((await v.get('/roles')).status, 403);
  assert.equal((await v.patch('/organization', { name: 'Hacked Name' })).status, 403);
  assert.equal((await v.put('/modules/attendance', { enabled: true })).status, 403);
  assert.equal((await v.post('/members', { email: 'z@x.example', displayName: 'Z', roleId: 'viewer' })).status, 403);
  assert.equal((await v.post('/roles', { name: 'Evil', permissions: ['records.read'] })).status, 403);
});

test('a manager can read members and roles but not change them', async () => {
  const { as, manager, staff } = await orgWithStaff();
  const m = as(manager);
  assert.equal((await m.get('/members')).status, 200);
  assert.equal((await m.get('/roles')).status, 200);
  assert.equal((await m.patch(`/members/${staff}`, { status: 'inactive' })).status, 403);
  assert.equal((await m.get('/audit-logs')).status, 403);
});

test('built-in roles cannot be edited or deleted', async () => {
  const { as } = await orgWithStaff();
  assert.equal((await as('admin').patch('/roles/staff', { name: 'Renamed' })).status, 403);
  assert.equal((await as('admin').delete('/roles/viewer')).status, 403);
});

test('custom roles: create, assign, update, and block deleting a role in use', async () => {
  const { as, staff } = await orgWithStaff();
  const created = await as('admin').post('/roles', { name: 'Cashier', permissions: ['records.read', 'records.write'] });
  assert.equal(created.status, 201);
  const roleId = created.body.role.id;
  assert.equal((await as('admin').post('/roles', { name: 'cashier', permissions: [] })).status, 409);
  assert.equal((await as('admin').patch(`/members/${staff}`, { roleId })).status, 200);
  assert.equal((await as('admin').patch(`/roles/${roleId}`, { permissions: ['records.read'] })).status, 200);
  assert.equal((await as('admin').delete(`/roles/${roleId}`)).status, 409);
  await as('admin').patch(`/members/${staff}`, { roleId: 'staff' });
  assert.equal((await as('admin').delete(`/roles/${roleId}`)).status, 204);
});

test('unknown permissions and duplicates are rejected', async () => {
  const { as } = await orgWithStaff();
  assert.equal((await as('admin').post('/roles', { name: 'Bad', permissions: ['everything.allowed'] })).status, 400);
  assert.equal((await as('admin').post('/roles', { name: 'Dup', permissions: ['records.read', 'records.read'] })).status, 400);
});

test('privilege escalation: cannot grant permissions you do not hold', async () => {
  const { as, makeOrg, invite } = await orgWithStaff();
  // A delegated "HR" role that may manage members and roles but not modules or audit.
  // Includes the read permissions of the 'viewer' role so HR is allowed to manage viewers.
  const hr = await as('admin').post('/roles', { name: 'HR', permissions: ['organization.read', 'modules.read', 'records.read', 'members.read', 'members.manage', 'roles.read', 'roles.manage'] });
  const hrUid = await invite('admin', 'hr@x.example', hr.body.role.id);
  const h = as(hrUid);
  // Cannot create a role containing a permission HR itself lacks.
  assert.equal((await h.post('/roles', { name: 'Super', permissions: ['modules.manage'] })).status, 403);
  // Cannot assign the org_admin role.
  assert.equal((await h.post('/members', { email: 'new@x.example', displayName: 'N', roleId: 'org_admin' })).status, 403);
  // Cannot promote a colleague to org_admin.
  const staff = await invite('admin', 'colleague@x.example', 'viewer');
  assert.equal((await h.patch(`/members/${staff}`, { roleId: 'org_admin' })).status, 403);
  // Cannot manage someone whose role holds permissions HR lacks (staff can write records, HR cannot).
  const writer = await invite('admin', 'writer@x.example', 'staff');
  assert.equal((await h.patch(`/members/${writer}`, { status: 'inactive' })).status, 403);
  // Cannot demote or deactivate the admin.
  assert.equal((await h.patch('/members/admin', { status: 'inactive' })).status, 403);
  // CAN do things within its own level.
  assert.equal((await h.patch(`/members/${staff}`, { status: 'inactive' })).status, 200);
  assert.ok(makeOrg);
});

test('cannot change your own role or status', async () => {
  const { as, staff } = await orgWithStaff();
  assert.equal((await as('admin').patch('/members/admin', { roleId: 'viewer' })).status, 403);
  assert.equal((await as(staff).patch(`/members/${staff}`, { roleId: 'org_admin' })).status, 403);
});

test('the last active administrator cannot be removed', async () => {
  const { as, invite } = await orgWithStaff();
  const second = await invite('admin', 'admin2@x.example', 'org_admin');

  // Two active admins: one may deactivate the other.
  assert.equal((await as('admin').patch(`/members/${second}`, { status: 'inactive' })).status, 200);

  // Re-activate, then make "second" the only active admin by deactivating "admin" from their side.
  assert.equal((await as('admin').patch(`/members/${second}`, { status: 'active' })).status, 200);
  assert.equal((await as(second).patch('/members/admin', { status: 'inactive' })).status, 200);

  // Now "second" is the ONLY active admin. A third party with admin power cannot remove them either:
  // create another admin-level actor would add an admin, so instead prove the guard directly.
  const third = await invite(second, 'admin3@x.example', 'org_admin');
  assert.equal((await as(third).patch(`/members/${second}`, { roleId: 'viewer' })).status, 200); // 2 admins -> ok
  // Now "third" is the sole active admin; "second" (now a viewer) has no power, and third cannot self-modify.
  assert.equal((await as(third).patch(`/members/${third}`, { status: 'inactive' })).status, 403);
});

test('LAST_ADMIN guard: the final active org_admin cannot be demoted by a delegated manager', async () => {
  const { as, makeOrg, invite, store } = setup();
  const orgId = await makeOrg('solo');
  // A custom role holding every permission, so it may legally manage the org_admin.
  const all = require('../src/permissions').ALL_PERMISSIONS;
  const role = await as('solo').post('/roles', { name: 'Co-owner', permissions: all });
  const coOwner = await invite('solo', 'co@x.example', role.body.role.id);
  // solo is the only active org_admin. The co-owner tries to deactivate them.
  const res = await as(coOwner).patch('/members/solo', { status: 'inactive' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'LAST_ADMIN');
  assert.equal((await store.get(`organizations/${orgId}/members/solo`)).status, 'active');
  const res2 = await as(coOwner).patch('/members/solo', { roleId: 'viewer' });
  assert.equal(res2.status, 409);
  assert.equal(res2.body.error.code, 'LAST_ADMIN');
});

test('deactivated members are locked out immediately', async () => {
  const { as, staff } = await orgWithStaff();
  assert.equal((await as(staff).get('/organization')).status, 200);
  assert.equal((await as('admin').patch(`/members/${staff}`, { status: 'inactive' })).status, 200);
  const res = await as(staff).get('/organization');
  assert.equal(res.status, 403);
  assert.equal(res.body.error.code, 'MEMBER_INACTIVE');
  assert.equal((await as('admin').patch(`/members/${staff}`, { status: 'active' })).status, 200);
  assert.equal((await as(staff).get('/organization')).status, 200);
});

test('permission changes take effect on the next request', async () => {
  const { as, staff } = await orgWithStaff();
  const role = await as('admin').post('/roles', { name: 'Auditor', permissions: ['organization.read', 'audit.read'] });
  await as('admin').patch(`/members/${staff}`, { roleId: role.body.role.id });
  assert.equal((await as(staff).get('/audit-logs')).status, 200);
  await as('admin').patch(`/roles/${role.body.role.id}`, { permissions: ['organization.read'] });
  assert.equal((await as(staff).get('/audit-logs')).status, 403);
});

test('invite response gives a setup link but the audit log never contains it', async () => {
  const { as } = await orgWithStaff();
  const res = await as('admin').post('/members', { email: 'fresh@x.example', displayName: 'Fresh', roleId: 'staff' });
  assert.equal(res.status, 201);
  assert.match(res.body.passwordSetupLink, /^https:/);
  const logs = JSON.stringify((await as('admin').get('/audit-logs')).body);
  assert.ok(!logs.includes('passwordSetupLink'));
  assert.ok(!logs.includes('reset?e='));
});

test('inviting validates email, role and rejects unknown fields', async () => {
  const { as } = await orgWithStaff();
  assert.equal((await as('admin').post('/members', { email: 'not-an-email', displayName: 'N', roleId: 'staff' })).status, 400);
  assert.equal((await as('admin').post('/members', { email: 'a@x.example', displayName: 'N', roleId: 'nope' })).status, 400);
  assert.equal((await as('admin').post('/members', { email: 'a@x.example', displayName: 'N', roleId: 'staff', status: 'active' })).status, 400);
});
