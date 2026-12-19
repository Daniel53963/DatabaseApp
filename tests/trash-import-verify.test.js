const test = require('node:test');
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; // valid UUID record id
const assert = require('node:assert');
const { setup } = require('./helpers');

const M = 'students_and_classes';

async function org(t, uid) {
  const orgId = await t.makeOrg(uid);
  await t.as(uid).put(`/modules/${M}`, { enabled: true });
  return orgId;
}

test('deleting sends a record to the recycle bin and it can be restored', async () => {
  const t = setup();
  const orgId = await org(t, 'a1');
  const a = t.as('a1');
  const { body } = await a.post(`/records/${M}/departments`, { name: 'Physics' });
  const id = body.record.id;
  assert.equal((await a.delete(`/records/${M}/departments/${id}`)).status, 204);
  assert.equal((await a.get(`/records/${M}/departments`)).body.records.length, 0);
  const bin = await a.get('/trash');
  assert.equal(bin.body.items.length, 1);
  assert.equal(bin.body.items[0].title, 'Physics');
  assert.equal((await a.post(`/trash/${id}/restore`, {})).status, 200);
  const list = await a.get(`/records/${M}/departments`);
  assert.equal(list.body.records[0].name, 'Physics');
  assert.equal((await a.get('/trash')).body.items.length, 0);
  assert.ok(orgId);
});

test('recycle bin is private to the organization and needs write permission', async () => {
  const t = setup();
  await org(t, 'b1');
  await org(t, 'b2');
  const { body } = await t.as('b1').post(`/records/${M}/departments`, { name: 'Secret' });
  await t.as('b1').delete(`/records/${M}/departments/${body.record.id}`);
  assert.equal((await t.as('b2').get('/trash')).body.items.length, 0);
  assert.equal((await t.as('b2').post(`/trash/${body.record.id}/restore`, {})).status, 404);
  assert.equal((await t.as('b2').delete(`/trash/${body.record.id}`)).status, 404);
  const viewer = await t.invite('b1', 'v@x.com', 'viewer');
  assert.equal((await t.as(viewer).get('/trash')).status, 403);
});

test('items older than 30 days are removed from the bin; permanent delete works', async () => {
  const t = setup();
  const orgId = await org(t, 'c1');
  const a = t.as('c1');
  const r1 = (await a.post(`/records/${M}/departments`, { name: 'Old' })).body.record.id;
  const r2 = (await a.post(`/records/${M}/departments`, { name: 'Fresh' })).body.record.id;
  await a.delete(`/records/${M}/departments/${r1}`);
  await a.delete(`/records/${M}/departments/${r2}`);
  await t.store.update(`organizations/${orgId}/trash/${r1}`, { deletedAt: new Date(Date.now() - 31 * 86400000).toISOString() });
  const bin = await a.get('/trash');
  assert.deepEqual(bin.body.items.map((i) => i.title), ['Fresh']);
  assert.equal((await a.delete(`/trash/${r2}`)).status, 204);
  assert.equal((await a.get('/trash')).body.items.length, 0);
});

test('bulk import creates valid rows, reports bad ones, checks links', async () => {
  const t = setup();
  await org(t, 'd1');
  const a = t.as('d1');
  await a.post(`/records/${M}/departments`, { name: 'Computer Science' });
  const res = await a.post(`/records/${M}/students/import`, { rows: [
    { fullName: 'Ada', department: 'Computer Science' },
    { fullName: '', department: 'Computer Science' },
    { fullName: 'Bola', department: 'Nowhere' },
    { fullName: 'Chi', hack: 'x' },
  ] });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.created, 1);
  assert.deepEqual(res.body.errors.map((e) => e.row), [2, 3, 4]);
  assert.equal((await a.get(`/records/${M}/students`)).body.records.length, 1);
});

test('import respects roles, size and plan limits', async () => {
  const t = setup({ billing: { enforce: true } });
  const orgId = await org(t, 'e1');
  await t.store.update(`organizations/${orgId}`, { plan: { id: 'free', expiresAt: null } });
  const viewer = await t.invite('e1', 'v@x.com', 'viewer');
  assert.equal((await t.as(viewer).post(`/records/${M}/departments/import`, { rows: [{ name: 'X' }] })).status, 403);
  const tooMany = await t.as('e1').post(`/records/${M}/departments/import`, { rows: Array.from({ length: 101 }, (_, i) => ({ name: `D${i}` })) });
  assert.equal(tooMany.status, 400);
  const coll = `organizations/${orgId}/rec_${M}_departments`;
  for (let i = 0; i < 199; i += 1) await t.store.set(`${coll}/${uid(i)}`, { name: `D${i}`, createdAt: new Date().toISOString() });
  const res = await t.as('e1').post(`/records/${M}/departments/import`, { rows: [{ name: 'One' }, { name: 'Two' }] });
  assert.equal(res.body.created, 1);
  assert.match(res.body.errors[0].message, /limit/i);
});

test('email verification is required to create an organization when switched on', async () => {
  const on = setup({ requireVerifiedEmail: true });
  on.auth.unverified.add('f1');
  const blocked = await on.as('f1').post('/organizations', { name: 'Test Org', type: 'school', adminName: 'A' });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.error.code, 'EMAIL_NOT_VERIFIED');
  on.auth.unverified.delete('f1');
  assert.equal((await on.as('f1').post('/organizations', { name: 'Test Org', type: 'school', adminName: 'A' })).status, 201);
  const off = setup();
  off.auth.unverified.add('f2');
  assert.equal((await off.as('f2').post('/organizations', { name: 'Test Org', type: 'school', adminName: 'A' })).status, 201);
});
