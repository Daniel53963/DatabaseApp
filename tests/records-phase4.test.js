const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { setup } = require('./helpers');

const M = 'students_and_classes';
async function world() {
  const t = setup(); const org = await t.makeOrg('u1'); const a = t.as('u1');
  assert.equal((await a.put(`/modules/${M}`, { enabled: true })).status, 200);
  return { t, org, a };
}
const coll = (org, ent) => `organizations/${org}/rec_${M}_${ent}`;
const iso = (n) => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString();
async function seedStudents(t, org, n) {
  for (let i = 0; i < n; i += 1) await t.store.set(`${coll(org, 'students')}/${randomUUID()}`, { fullName: `Student ${String(i).padStart(4, '0')}`, status: 'Active', createdAt: iso(i), updatedAt: iso(i) });
}

test('paging: walking every page returns each record once, newest first, and stops', async () => {
  const { t, org, a } = await world(); await seedStudents(t, org, 120);
  const seen = []; let cursor = null; let pages = 0;
  do {
    const r = (await a.get(`/records/${M}/students?limit=50${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).body;
    seen.push(...r.records.map((x) => x.fullName)); cursor = r.nextCursor; pages += 1;
  } while (cursor && pages < 10);
  assert.equal(pages, 3); assert.equal(seen.length, 120); assert.equal(new Set(seen).size, 120);
  assert.equal(seen[0], 'Student 0119'); assert.equal(seen[119], 'Student 0000');
});

test('paging: no limit keeps the old behaviour; bad values are refused', async () => {
  const { t, org, a } = await world(); await seedStudents(t, org, 3);
  const old = (await a.get(`/records/${M}/students`)).body;
  assert.equal(old.records.length, 3); assert.equal(old.limit, 200); assert.equal(old.nextCursor, null);
  assert.equal((await a.get(`/records/${M}/students?limit=0`)).status, 400);
  assert.equal((await a.get(`/records/${M}/students?limit=101`)).status, 400);
  assert.equal((await a.get(`/records/${M}/students?cursor=banana`)).status, 400);
});

test('search finds records anywhere in the list, across fields, case-insensitively', async () => {
  const { t, org, a } = await world(); await seedStudents(t, org, 300);
  await t.store.set(`${coll(org, 'students')}/${randomUUID()}`, { fullName: 'Chika Obi', guardianName: 'Mrs Okafor', status: 'Active', createdAt: iso(-5000), updatedAt: iso(-5000) });
  const r = (await a.get(`/records/${M}/students?q=OKAFOR`)).body;
  assert.deepEqual(r.records.map((x) => x.fullName), ['Chika Obi']);
  assert.equal(r.nextCursor, null); assert.equal(r.truncated, false);
  const two = (await a.get(`/records/${M}/students?q=chika%20okafor`)).body; assert.equal(two.records.length, 1);
  assert.equal((await a.get(`/records/${M}/students?q=zzzz-nothing`)).body.records.length, 0);
});

test('search that fills a page hands back a cursor to continue; scan limit is reported honestly', async () => {
  const { t, org, a } = await world(); await seedStudents(t, org, 2100);
  const first = (await a.get(`/records/${M}/students?q=student&limit=100`)).body;
  assert.equal(first.records.length, 100); assert.ok(first.nextCursor);
  const second = (await a.get(`/records/${M}/students?q=student&limit=100&cursor=${encodeURIComponent(first.nextCursor)}`)).body;
  assert.equal(second.records.length, 100);
  assert.equal(new Set([...first.records, ...second.records].map((r) => r.id)).size, 200);
  const miss = (await a.get(`/records/${M}/students?q=nomatchatall`)).body;
  assert.equal(miss.records.length, 0); assert.equal(miss.truncated, true, 'searched only the newest 2000'); assert.ok(miss.nextCursor);
});

test('search never leaks another organization', async () => {
  const { t, org, a } = await world(); await seedStudents(t, org, 2);
  await t.makeOrg('u2', 'Other'); const b = t.as('u2'); await b.put(`/modules/${M}`, { enabled: true });
  assert.equal((await b.get(`/records/${M}/students?q=student`)).body.records.length, 0);
});

test('links remember the record id; two records with one name must be told apart', async () => {
  const { a } = await world();
  const d1 = (await a.post(`/records/${M}/departments`, { name: 'Physics' })).body.record;
  const s1 = (await a.post(`/records/${M}/students`, { fullName: 'Ada', department: 'Physics' })).body.record;
  assert.equal(s1.departmentId, d1.id);
  const d2 = (await a.post(`/records/${M}/departments`, { name: 'Physics' })).body.record; // same name again
  const amb = await a.post(`/records/${M}/students`, { fullName: 'Bola', department: 'Physics' });
  assert.equal(amb.status, 400); assert.match(amb.body.error.message, /more than one/i);
  const ok = await a.post(`/records/${M}/students`, { fullName: 'Bola', department: 'Physics', departmentId: d2.id });
  assert.equal(ok.status, 201); assert.equal(ok.body.record.departmentId, d2.id);
});

test('a link id from another organization, or a made-up one, is refused', async () => {
  const { a, t } = await world();
  await t.makeOrg('u2', 'Other'); const b = t.as('u2'); await b.put(`/modules/${M}`, { enabled: true });
  const foreign = (await b.post(`/records/${M}/departments`, { name: 'Chem' })).body.record;
  assert.equal((await a.post(`/records/${M}/students`, { fullName: 'X', department: 'Chem', departmentId: foreign.id })).status, 400);
  assert.equal((await a.post(`/records/${M}/students`, { fullName: 'X', departmentId: randomUUID() })).status, 400);
  assert.equal((await a.post(`/records/${M}/students`, { fullName: 'X', departmentId: 'not-a-uuid' })).status, 400);
});

test('renaming a record updates the records linked to it', async () => {
  const { a, t, org } = await world();
  const d = (await a.post(`/records/${M}/departments`, { name: 'Physics' })).body.record;
  const s = (await a.post(`/records/${M}/students`, { fullName: 'Ada', department: 'Physics' })).body.record;
  const other = (await a.post(`/records/${M}/departments`, { name: 'Maths' })).body.record;
  const s2 = (await a.post(`/records/${M}/students`, { fullName: 'Bayo', department: 'Maths' })).body.record;
  const r = await a.patch(`/records/${M}/departments/${d.id}`, { name: 'Applied Physics' });
  assert.equal(r.status, 200);
  assert.equal((await t.store.get(`${coll(org, 'students')}/${s.id}`)).department, 'Applied Physics');
  assert.equal((await t.store.get(`${coll(org, 'students')}/${s2.id}`)).department, 'Maths', 'unrelated record untouched');
  assert.ok(other.id);
});

test('older links that only have a name follow a rename when the name was unique', async () => {
  const { a, t, org } = await world();
  const d = (await a.post(`/records/${M}/departments`, { name: 'Biology' })).body.record;
  await t.store.set(`${coll(org, 'students')}/${randomUUID()}`, { fullName: 'Legacy', department: 'Biology', createdAt: iso(1), updatedAt: iso(1) });
  await a.patch(`/records/${M}/departments/${d.id}`, { name: 'Life Sciences' });
  const rows = await t.store.list(coll(org, 'students'));
  assert.equal(rows[0].department, 'Life Sciences'); assert.equal(rows[0].departmentId, d.id);
});

test('a legacy name shared by two records is NOT guessed on rename', async () => {
  const { a, t, org } = await world();
  const d1 = (await a.post(`/records/${M}/departments`, { name: 'Arts' })).body.record;
  await a.post(`/records/${M}/departments`, { name: 'Arts' });
  await t.store.set(`${coll(org, 'students')}/${randomUUID()}`, { fullName: 'Legacy', department: 'Arts', createdAt: iso(1), updatedAt: iso(1) });
  await a.patch(`/records/${M}/departments/${d1.id}`, { name: 'Fine Arts' });
  assert.equal((await t.store.list(coll(org, 'students')))[0].department, 'Arts');
});

test('clearing a link also clears its id', async () => {
  const { a } = await world();
  await a.post(`/records/${M}/departments`, { name: 'Physics' });
  const s = (await a.post(`/records/${M}/students`, { fullName: 'Ada', department: 'Physics' })).body.record;
  const r = await a.patch(`/records/${M}/students/${s.id}`, { department: '' });
  assert.equal(r.status, 200); assert.ok(!r.body.record.departmentId);
});

test('options list gives ids and tells same-named records apart', async () => {
  const { a } = await world();
  await a.post(`/records/${M}/departments`, { name: 'Physics' }); await a.post(`/records/${M}/departments`, { name: 'Physics' }); await a.post(`/records/${M}/departments`, { name: 'Maths' });
  const r = (await a.get(`/records/${M}/departments/options`)).body;
  assert.deepEqual(r.options, ['Maths', 'Physics']);
  assert.equal(r.items.length, 3);
  assert.equal(r.items.filter((i) => i.label === 'Physics' && i.hint).length, 2);
  assert.equal(r.items.find((i) => i.label === 'Maths').hint, '');
});

test('import: rows get distinct times so paging never skips them; ambiguous links are reported', async () => {
  const { a } = await world();
  await a.post(`/records/${M}/departments`, { name: 'Physics' }); await a.post(`/records/${M}/departments`, { name: 'Physics' });
  const rows = Array.from({ length: 60 }, (_, i) => ({ fullName: `Imp ${i}` }));
  rows.push({ fullName: 'Needs pick', department: 'Physics' });
  const r = (await a.post(`/records/${M}/students/import`, { rows })).body;
  assert.equal(r.created, 60); assert.equal(r.errors.length, 1); assert.match(r.errors[0].message, /more than one/i);
  const seen = new Set(); let cursor = null;
  do { const p = (await a.get(`/records/${M}/students?limit=25${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`)).body; p.records.forEach((x) => seen.add(x.id)); cursor = p.nextCursor; } while (cursor);
  assert.equal(seen.size, 60);
});
