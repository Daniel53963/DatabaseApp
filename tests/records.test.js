const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');
const { MODULE_ENTITIES } = require('../src/moduleSchemas');

async function orgWithModule(ctx, uid, name, moduleId = 'students_and_classes') {
  await ctx.makeOrg(uid, name);
  const r = await ctx.as(uid).put(`/modules/${moduleId}`, { enabled: true });
  assert.equal(r.status, 200);
}

test('records need the module to be switched on', async () => {
  const c = setup();
  await c.makeOrg('alice');
  const res = await c.as('alice').post('/records/students_and_classes/students', { fullName: 'Ada' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'MODULE_DISABLED');
});

test('create, list, update and delete a record', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  const a = c.as('alice');
  const made = await a.post('/records/students_and_classes/students', { fullName: ' Ada Obi ', matricNo: 'M001' });
  assert.equal(made.status, 201);
  assert.equal(made.body.record.fullName, 'Ada Obi');
  const id = made.body.record.id;
  assert.equal((await a.get('/records/students_and_classes/students')).body.records.length, 1);
  const upd = await a.patch(`/records/students_and_classes/students/${id}`, { matricNo: 'M002', guardianPhone: '' });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.record.matricNo, 'M002');
  assert.equal(upd.body.record.fullName, 'Ada Obi');
  assert.equal((await a.delete(`/records/students_and_classes/students/${id}`)).status, 204);
  assert.equal((await a.get('/records/students_and_classes/students')).body.records.length, 0);
  assert.equal((await a.delete(`/records/students_and_classes/students/${id}`)).status, 404);
});

test('validation: required, unknown fields, types, dates, selects, email', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  const a = c.as('alice');
  const url = '/records/students_and_classes/students';
  assert.equal((await a.post(url, {})).status, 400);
  assert.equal((await a.post(url, { fullName: '   ' })).status, 400);
  assert.equal((await a.post(url, { fullName: 'X', orgId: 'other' })).status, 400, 'unknown field rejected');
  assert.equal((await a.post(url, { fullName: 'X', createdBy: 'someone' })).status, 400, 'cannot forge system fields');
  assert.equal((await a.post(url, { fullName: 'X', dateOfBirth: '2020-02-31' })).status, 400, 'impossible date');
  assert.equal((await a.post(url, { fullName: 'X', dateOfBirth: '2020-02-28' })).status, 201);
  assert.equal((await a.post(url, { fullName: 'X', gender: 'Robot' })).status, 400);
  assert.equal((await a.post(url, { fullName: 'x'.repeat(201) })).status, 400);
  assert.equal((await a.post('/records/students_and_classes/classes', { name: 'A', capacity: 'many' })).status, 400);
  assert.equal((await a.post('/records/students_and_classes/classes', { name: 'A', capacity: 30 })).status, 201);
  assert.equal((await a.patch(`${url}/nope`, { matricNo: 'x' })).status, 404);
  const one = (await a.get(url)).body.records[0].id;
  assert.equal((await a.patch(`${url}/${one}`, {})).status, 400, 'empty patch');
  assert.equal((await a.patch(`${url}/${one}`, { fullName: '' })).status, 400, 'cannot blank a required field');
});

test('unknown module or record type returns 404, including prototype names', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  const a = c.as('alice');
  for (const p of ['/records/nope/students', '/records/students_and_classes/nope', '/records/__proto__/students', '/records/students_and_classes/constructor']) {
    assert.equal((await a.get(p)).status, 404, p);
  }
});

test('records are isolated between organizations', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  await orgWithModule(c, 'bob', 'School B');
  const rec = (await c.as('alice').post('/records/students_and_classes/students', { fullName: 'Secret Student' })).body.record;
  const bob = c.as('bob');
  assert.equal((await bob.get('/records/students_and_classes/students')).body.records.length, 0);
  assert.equal((await bob.patch(`/records/students_and_classes/students/${rec.id}`, { fullName: 'Hacked' })).status, 404);
  assert.equal((await bob.delete(`/records/students_and_classes/students/${rec.id}`)).status, 404);
  assert.equal((await c.as('alice').get('/records/students_and_classes/students')).body.records[0].fullName, 'Secret Student');
});

test('permissions: viewer reads only; no-records role reads nothing', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  const viewer = await c.invite('alice', 'v@x.com', 'viewer');
  const a = c.as('alice');
  const made = await a.post('/records/students_and_classes/students', { fullName: 'Ada' });
  const v = c.as(viewer);
  assert.equal((await v.get('/records/students_and_classes/students')).status, 200);
  assert.equal((await v.post('/records/students_and_classes/students', { fullName: 'Z' })).status, 403);
  assert.equal((await v.patch(`/records/students_and_classes/students/${made.body.record.id}`, { matricNo: 'x' })).status, 403);
  assert.equal((await v.delete(`/records/students_and_classes/students/${made.body.record.id}`)).status, 403);
  const role = await a.post('/roles', { name: 'Nothing', permissions: ['organization.read'] });
  const nobody = await c.invite('alice', 'n@x.com', role.body.role.id);
  assert.equal((await c.as(nobody).get('/records/students_and_classes/students')).status, 403);
});

test('audit entries never contain record contents', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  const a = c.as('alice');
  const r = await a.post('/records/students_and_classes/students', { fullName: 'Very Private Name' });
  await a.patch(`/records/students_and_classes/students/${r.body.record.id}`, { notes: 'sensitive' });
  const log = await a.get('/audit-logs?limit=50');
  const actions = log.body.entries.map((e) => e.action);
  assert.ok(actions.includes('record.created') && actions.includes('record.updated'));
  assert.doesNotMatch(JSON.stringify(log.body), /Very Private Name|sensitive/);
});

// Creates the smallest valid record of a type, making any records it must link to first.
async function minimal(a, moduleId, entity, made = new Set()) {
  const def = MODULE_ENTITIES[moduleId][entity];
  const body = {};
  for (const f of def.fields.filter((x) => x.required)) {
    if (f.type === 'ref') {
      await minimal(a, moduleId, f.ref, made);
      body[f.key] = MODULE_ENTITIES[moduleId][f.ref].fields.find((x) => x.key === MODULE_ENTITIES[moduleId][f.ref].title).type === 'date' ? '2027-01-15' : 'Sample';
    } else body[f.key] = f.type === 'date' ? '2027-01-15' : f.type === 'number' ? 5 : f.type === 'select' ? f.options[0] : f.type === 'email' ? 'a@b.co' : 'Sample';
  }
  if (made.has(`${moduleId}.${entity}`)) return body;
  made.add(`${moduleId}.${entity}`);
  const res = await a.post(`/records/${moduleId}/${entity}`, body);
  assert.equal(res.status, 201, `${moduleId}.${entity}: ${JSON.stringify(res.body)}`);
  return body;
}

test('every module definition is valid and every entity can be created with minimal data', async () => {
  const c = setup();
  await c.makeOrg('alice');
  const a = c.as('alice');
  for (const [moduleId, entities] of Object.entries(MODULE_ENTITIES)) {
    assert.equal((await a.put(`/modules/${moduleId}`, { enabled: true })).status, 200);
    const made = new Set();
    for (const [entity, def] of Object.entries(entities)) {
      const keys = def.fields.map((f) => f.key);
      assert.ok(keys.includes(def.title), `${moduleId}.${entity} title field exists`);
      for (const f of def.fields.filter((x) => x.type === 'ref')) assert.ok(entities[f.ref], `${moduleId}.${entity}.${f.key} links to a real type`);
      await minimal(a, moduleId, entity, made);
    }
  }
});

test('linked fields: must pick an existing record; links are same organization only', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  await orgWithModule(c, 'bob', 'School B');
  const a = c.as('alice');
  const S = '/records/students_and_classes';
  // department does not exist yet
  let r = await a.post(`${S}/students`, { fullName: 'Ada', department: 'Physics' });
  assert.equal(r.status, 400);
  assert.match(r.body.error.message, /existing department/i);
  assert.equal((await a.post(`${S}/departments`, { name: 'Physics' })).status, 201);
  assert.equal((await a.post(`${S}/students`, { fullName: 'Ada', department: 'Physics' })).status, 201);
  assert.equal((await a.post(`${S}/students`, { fullName: 'No dept' })).status, 201, 'optional link may be empty');
  assert.equal((await a.post(`${S}/students`, { fullName: 'Typo', department: 'Physcis' })).status, 400);
  assert.equal((await a.post(`${S}/students`, { fullName: 'Case', department: 'physics' })).status, 400, 'exact match only');
  // another organization cannot use Alice's department
  assert.equal((await c.as('bob').post(`${S}/students`, { fullName: 'Bob student', department: 'Physics' })).status, 400);
  // required link
  assert.equal((await a.post(`${S}/registrations`, { studentName: 'Ada', courseCode: 'CSC101' })).status, 400);
  await a.post(`${S}/courses`, { code: 'CSC101', title: 'Intro' });
  assert.equal((await a.post(`${S}/registrations`, { studentName: 'Ada', courseCode: 'CSC101' })).status, 201);
  // updating: bad link refused, untouched legacy link not re-checked
  const id = (await a.get(`${S}/students`)).body.records.find((x) => x.fullName === 'Ada').id;
  assert.equal((await a.patch(`${S}/students/${id}`, { department: 'Nowhere' })).status, 400);
  assert.equal((await a.patch(`${S}/students/${id}`, { notes: 'fine' })).status, 200);
  assert.equal((await a.patch(`${S}/students/${id}`, { department: '' })).status, 200, 'link can be cleared');
});

test('options endpoint lists titles for pick-lists, sorted, de-duplicated, per organization', async () => {
  const c = setup();
  await orgWithModule(c, 'alice', 'School A');
  await orgWithModule(c, 'bob', 'School B');
  const a = c.as('alice');
  for (const n of ['Statistics', 'Physics', 'Physics']) await a.post('/records/students_and_classes/departments', { name: n });
  await c.as('bob').post('/records/students_and_classes/departments', { name: 'Secret Dept' });
  const res = await a.get('/records/students_and_classes/departments/options');
  assert.deepEqual(res.body.options, ['Physics', 'Statistics']);
  assert.equal((await c.as('bob').get('/records/students_and_classes/departments/options')).body.options.length, 1);
  assert.equal((await a.get('/records/students_and_classes/nope/options')).status, 404);
  const none = await a.post('/roles', { name: 'Nothing', permissions: ['organization.read'] });
  const nobody = await c.invite('alice', 'n@x.com', none.body.role.id);
  assert.equal((await c.as(nobody).get('/records/students_and_classes/departments/options')).status, 403);
});
