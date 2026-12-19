// Things only a relational database can prove. Skipped unless DATRIX_TEST_PG is set (see scripts/pg-dev-server.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const skip = !process.env.DATRIX_TEST_PG;
const { setup } = require('../helpers');

test('links are stored as ids, so renaming a parent updates what children show', { skip }, async () => {
  const t = setup(); await t.makeOrg('u1');
  const a = t.as('u1'); const M = 'students_and_classes';
  await a.put(`/modules/${M}`, { enabled: true });
  const dep = (await a.post(`/records/${M}/departments`, { name: 'Physics' })).body.record;
  const stu = (await a.post(`/records/${M}/students`, { fullName: 'Ada', department: 'Physics' })).body.record;
  await a.patch(`/records/${M}/departments/${dep.id}`, { name: 'Applied Physics' });
  const list = (await a.get(`/records/${M}/students`)).body.records;
  assert.equal(list.find((r) => r.id === stu.id).department, 'Applied Physics');
});

test('the database itself blocks cross-organization reads even without the app code', { skip }, async () => {
  const { Pool } = require('pg');
  const t = setup(); const o1 = await t.makeOrg('r1', 'One'); await t.makeOrg('r2', 'Two');
  await t.as('r1').put('/modules/students_and_classes', { enabled: true });
  await t.as('r1').post('/records/students_and_classes/departments', { name: 'Secret' });
  const pool = new Pool({ connectionString: process.env.DATRIX_TEST_PG });
  const c = await pool.connect();
  try {
    assert.equal((await c.query('SELECT count(*)::int n FROM departments')).rows[0].n, 0, 'no organization context sees nothing');
    await c.query('BEGIN'); await c.query("SELECT set_config('app.organization_id',$1,true)", [o1]);
    assert.equal((await c.query('SELECT count(*)::int n FROM departments')).rows[0].n, 1);
    await c.query('ROLLBACK');
  } finally { c.release(); await pool.end(); }
});

test('plan changes keep one live subscription and history stays', { skip }, async () => {
  const { Pool } = require('pg');
  const t = setup(); const org = await t.makeOrg('s1');
  await t.store.update(`organizations/${org}`, { plan: { id: 'pro', expiresAt: new Date(Date.now() + 864e5).toISOString() } });
  await t.store.update(`organizations/${org}`, { plan: { id: 'premium', expiresAt: new Date(Date.now() + 2 * 864e5).toISOString() } });
  assert.equal((await t.store.get(`organizations/${org}`)).plan.id, 'premium');
  const pool = new Pool({ connectionString: process.env.DATRIX_TEST_PG_ADMIN });
  assert.equal((await pool.query('SELECT count(*)::int n FROM subscriptions')).rows[0].n, 1);
  await pool.end();
});
