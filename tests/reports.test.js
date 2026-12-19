const { test } = require('node:test');
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`; // valid UUID record id
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

const S = '/records/students_and_classes/students';

async function school(c, uid = 'alice') {
  await c.makeOrg(uid, 'School');
  assert.equal((await c.as(uid).put('/modules/students_and_classes', { enabled: true })).status, 200);
  return c.as(uid);
}
const students = (res) => res.body.modules.find((m) => m.id === 'students_and_classes').entities.find((e) => e.id === 'students');

test('overview counts records and charts groups; only switched-on modules appear', async () => {
  const c = setup();
  const a = await school(c);
  for (const d of ['Computer Science', 'Statistics']) await a.post('/records/students_and_classes/departments', { name: d });
  for (const [name, dept, gender] of [['A', 'Computer Science', 'Male'], ['B', 'Computer Science', 'Female'], ['C', 'Statistics', 'Female'], ['D', '', 'Male']]) {
    assert.equal((await a.post(S, { fullName: name, department: dept, gender })).status, 201);
  }
  const res = await a.get('/reports/overview');
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.modules.map((m) => m.id), ['students_and_classes']);
  const st = students(res);
  assert.equal(st.total, 4);
  const dept = st.groups.find((g) => g.key === 'department');
  assert.deepEqual(dept.items, [{ label: 'Computer Science', count: 2 }, { label: 'Not set', count: 1 }, { label: 'Statistics', count: 1 }]);
  const gender = st.groups.find((g) => g.key === 'gender').items.slice().sort((x, y) => x.label.localeCompare(y.label));
  assert.deepEqual(gender, [{ label: 'Female', count: 2 }, { label: 'Male', count: 2 }]);
  assert.equal(st.sampled, null);
});

test('overview adds up money fields and counts empty types as zero', async () => {
  const c = setup();
  await c.makeOrg('alice', 'Shop');
  const a = c.as('alice');
  await a.put('/modules/inventory_and_sales', { enabled: true });
  for (const n of ['Phone', 'Case']) await a.post('/records/inventory_and_sales/products', { name: n });
  await a.post('/records/inventory_and_sales/sales', { item: 'Phone', date: '2027-01-02', amount: 1500.5 });
  await a.post('/records/inventory_and_sales/sales', { item: 'Case', date: '2027-01-03', amount: 500 });
  const m = (await a.get('/reports/overview')).body.modules[0];
  const sales = m.entities.find((e) => e.id === 'sales');
  assert.deepEqual(sales.sum, { label: 'Total sales', value: 2000.5 });
  assert.equal(m.entities.find((e) => e.id === 'customers').total, 0);
});

test('chart items beyond the top 8 are grouped as Other', async () => {
  const c = setup();
  const a = await school(c);
  for (let i = 0; i < 10; i++) await a.post('/records/students_and_classes/departments', { name: `Dept ${i}` });
  for (let i = 0; i < 10; i++) await a.post(S, { fullName: `S${i}`, department: `Dept ${i}` });
  const items = students(await a.get('/reports/overview')).groups.find((g) => g.key === 'department').items;
  assert.equal(items.length, 9);
  assert.deepEqual(items[8], { label: 'Other', count: 2 });
  assert.equal(items.reduce((n, i) => n + i.count, 0), 10);
});

test('report refreshes after a record changes (saved copy is cleared)', async () => {
  const c = setup();
  const a = await school(c);
  const r = await a.post(S, { fullName: 'One' });
  assert.equal(students(await a.get('/reports/overview')).total, 1);
  await a.post(S, { fullName: 'Two' });
  assert.equal(students(await a.get('/reports/overview')).total, 2);
  await a.delete(`${S}/${r.body.record.id}`);
  assert.equal(students(await a.get('/reports/overview')).total, 1);
});

test('report refreshes when a module is switched on or off', async () => {
  const c = setup();
  const a = await school(c);
  assert.equal((await a.get('/reports/overview')).body.modules.length, 1);
  await a.put('/modules/attendance', { enabled: true });
  assert.equal((await a.get('/reports/overview')).body.modules.length, 2);
  await a.put('/modules/attendance', { enabled: false });
  assert.equal((await a.get('/reports/overview')).body.modules.length, 1);
});

test('reports never mix organizations and need records.read', async () => {
  const c = setup();
  const a = await school(c, 'alice');
  await school(c, 'bob');
  await a.post(S, { fullName: 'Alice student' });
  assert.equal(students(await c.as('bob').get('/reports/overview')).total, 0);
  const role = await a.post('/roles', { name: 'Nothing', permissions: ['organization.read'] });
  const nobody = await c.invite('alice', 'n@x.com', role.body.role.id);
  assert.equal((await c.as(nobody).get('/reports/overview')).status, 403);
  const viewer = await c.invite('alice', 'v@x.com', 'viewer');
  assert.equal((await c.as(viewer).get('/reports/overview')).status, 200);
});

test('a chart where nothing is filled in is left out', async () => {
  const c = setup();
  const a = await school(c);
  await a.post(S, { fullName: 'Only a name' });
  const st = students(await a.get('/reports/overview'));
  assert.equal(st.total, 1);
  assert.deepEqual(st.groups, []);
});

test('reports show how many records are new this week', async () => {
  const { setup } = require('./helpers');
  const t = setup();
  const orgId = await t.makeOrg('w1');
  await t.as('w1').put('/modules/students_and_classes', { enabled: true });
  const coll = `organizations/${orgId}/rec_students_and_classes_departments`;
  await t.store.set(`${coll}/${uid(1)}`, { name: 'Old', createdAt: new Date(Date.now() - 30 * 86400000).toISOString() });
  await t.store.set(`${coll}/${uid(2)}`, { name: 'New', createdAt: new Date().toISOString() });
  const rep = await t.as('w1').get('/reports/overview');
  const dep = rep.body.modules[0].entities.find((e) => e.id === 'departments');
  assert.equal(dep.total, 2);
  assert.equal(dep.recent, 1);
});
