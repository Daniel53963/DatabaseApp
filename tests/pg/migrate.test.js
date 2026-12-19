// Runs the migrator against a REAL PostgreSQL (embedded). Skipped when embedded-postgres is not installed.
// Run with:  npm run test:pg   (as a non-root user; PostgreSQL refuses to run as root)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let Embedded; let Client;
try { Embedded = require('embedded-postgres').default || require('embedded-postgres'); ({ Client } = require('pg')); } catch { /* skipped below */ }
const { setup } = require('../helpers');
const { run, formatReport } = require('../../src/migrate/firestoreToPostgres');

const skip = !Embedded;
const mig = (f) => fs.readFileSync(path.join(__dirname, '..', '..', 'migrations', f), 'utf8');
let pgServer; let admin; let n = 0;

async function freshDb() {
  const name = `m${++n}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const c = new Client({ host: 'localhost', port: 54331, user: 'postgres', password: 'pw', database: name });
  await c.connect();
  for (const f of ['001_core.sql', '002_domain.sql', '003_migration_map.sql']) await c.query(mig(f));
  return c;
}
const q = async (c, sql, p) => (await c.query(sql, p)).rows;

// A realistic source: two organizations with links, money, a recycle-bin record, a custom role, plans and payments.
async function seedSource() {
  const t = setup();
  const school = await t.makeOrg('ada', 'Bright School', 'school');
  const shop = await t.makeOrg('bola', 'Corner Shop', 'shop');
  const staff = await t.invite('ada', 'teacher@x.com', 'staff');
  const a = t.as('ada');
  await a.put('/modules/students_and_classes', { enabled: true });
  await a.put('/modules/staff_and_payroll', { enabled: true });
  await t.as('bola').put('/modules/inventory_and_sales', { enabled: true });
  const rec = async (who, mod, ent, body) => { const r = await who.post(`/records/${mod}/${ent}`, body); assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.record; };
  await rec(a, 'students_and_classes', 'departments', { name: 'Physics' });
  await rec(a, 'staff_and_payroll', 'departments', { name: 'Physics' }); // same name, other module: must not clash
  await rec(a, 'students_and_classes', 'students', { fullName: 'Chika Obi', department: 'Physics', level: '100 Level', dateOfBirth: '2008-02-29' });
  const gone = await rec(a, 'students_and_classes', 'students', { fullName: 'Deleted Dan' });
  await a.delete(`/records/students_and_classes/students/${gone.id}`);
  await rec(a, 'staff_and_payroll', 'employees', { fullName: 'Mr Ade', department: 'Physics', monthlySalary: 150000.5 });
  await rec(a, 'staff_and_payroll', 'employees', { fullName: 'Mrs Eze', monthlySalary: 200000 });
  await rec(t.as('bola'), 'inventory_and_sales', 'products', { name: 'Rice', price: 55000 });
  await rec(t.as('bola'), 'inventory_and_sales', 'customers', { name: 'Tunde' });
  await rec(t.as('bola'), 'inventory_and_sales', 'sales', { item: 'Rice', customer: 'Tunde', date: '2026-12-01', quantity: 2, amount: 110000 });
  await t.store.set('platformAdmins/root', { role: 'super_admin' });
  await t.store.update(`organizations/${shop}`, { plan: { id: 'pro', expiresAt: new Date(Date.now() + 20 * 86400000).toISOString() } });
  await t.store.set('paymentIntents/ref1', { orgId: shop, uid: 'bola', planId: 'pro', amountKobo: 1500000, status: 'paid', createdAt: new Date().toISOString(), paidAt: new Date().toISOString() });
  await t.store.set('platformAuditLogs/p1', { at: new Date().toISOString(), actorUid: 'root', action: 'organization.plan_set', targetId: shop, meta: { planId: 'pro' } });
  return { t, school, shop, staff };
}

test('migrator tests', { skip }, async (tt) => {
  pgServer = new Embedded({ databaseDir: path.join(process.env.HOME || '/tmp', `pgmig${Date.now()}`), user: 'postgres', password: 'pw', port: 54331, persistent: false });
  await pgServer.initialise(); await pgServer.start();
  admin = new Client({ host: 'localhost', port: 54331, user: 'postgres', password: 'pw', database: 'postgres' }); await admin.connect();
  try {
    await tt.test('dry run matches and saves nothing', async () => {
      const { t } = await seedSource(); const c = await freshDb();
      const r = await run({ store: t.store, client: c, commit: false });
      assert.equal(r.ok, true, formatReport(r));
      assert.equal(r.committed, false);
      assert.equal((await q(c, 'SELECT count(*)::int n FROM organizations'))[0].n, 0, 'rolled back');
      assert.equal((await q(c, 'SELECT count(*)::int n FROM migration_map'))[0].n, 0);
      assert.match(formatReport(r), /NOTHING was saved/);
      await c.end();
    });

    await tt.test('commit saves everything, links resolve, recycle bin kept, money exact', async () => {
      const { t, school, shop } = await seedSource(); const c = await freshDb();
      const r = await run({ store: t.store, client: c, commit: true });
      assert.equal(r.ok, true, formatReport(r)); assert.equal(r.committed, true);
      await c.query("SELECT set_config('app.platform','on',false)");
      assert.equal((await q(c, 'SELECT count(*)::int n FROM organizations'))[0].n, 2);
      const stu = await q(c, "SELECT s.full_name, s.deleted_at, d.name dept FROM students s LEFT JOIN departments d ON d.id=s.department_id ORDER BY s.full_name");
      assert.deepEqual(stu.map((s) => [s.full_name, s.dept, !!s.deleted_at]), [['Chika Obi', 'Physics', false], ['Deleted Dan', null, true]]);
      const emp = await q(c, 'SELECT e.full_name, e.monthly_salary::float8 sal, d.name dept FROM employees e LEFT JOIN departments_staff d ON d.id=e.department_id ORDER BY 1');
      assert.deepEqual(emp.map((e) => [e.full_name, e.sal, e.dept]), [['Mr Ade', 150000.5, 'Physics'], ['Mrs Eze', 200000, null]]);
      const sale = (await q(c, 'SELECT p.name pn, cu.name cn, s.amount::float8 total FROM sales s JOIN products p ON p.id=s.item_id JOIN customers cu ON cu.id=s.customer_id'))[0];
      assert.deepEqual([sale.pn, sale.cn, sale.total], ['Rice', 'Tunde', 110000]);
      assert.equal((await q(c, "SELECT count(*)::int n FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE p.plan_key='pro' AND s.status='active'"))[0].n, 1);
      assert.equal((await q(c, "SELECT amount_minor::int a, status FROM payment_transactions"))[0].status, 'success');
      assert.equal((await q(c, "SELECT count(*)::int n FROM platform_admins"))[0].n, 1);
      assert.equal((await q(c, `SELECT count(*)::int n FROM audit_logs WHERE organization_id='${school}'`))[0].n > 0, true);
      assert.equal((await q(c, `SELECT count(*)::int n FROM organization_modules WHERE organization_id='${shop}'`))[0].n, 1);
      assert.equal((await q(c, 'SELECT count(*)::int n FROM migration_map'))[0].n > 5, true);
      await c.end();
    });

    await tt.test('tenant isolation holds on migrated data (RLS)', async () => {
      const { t, school, shop } = await seedSource(); const c = await freshDb();
      await run({ store: t.store, client: c, commit: true });
      await c.query("CREATE ROLE app2 LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS");
      await c.query('GRANT USAGE ON SCHEMA public TO app2; GRANT SELECT ON ALL TABLES IN SCHEMA public TO app2');
      const dbName = (await q(c, 'SELECT current_database() d'))[0].d;
      const app = new Client({ host: 'localhost', port: 54331, user: 'app2', password: 'pw', database: dbName }); await app.connect();
      await app.query('BEGIN'); await app.query("SELECT set_config('app.organization_id',$1,true)", [shop]);
      assert.equal((await q(app, 'SELECT count(*)::int n FROM students'))[0].n, 0, 'shop must not see school students');
      assert.equal((await q(app, 'SELECT count(*)::int n FROM products'))[0].n, 1);
      await app.query('ROLLBACK');
      await app.query('BEGIN'); await app.query("SELECT set_config('app.organization_id',$1,true)", [school]);
      assert.equal((await q(app, 'SELECT count(*)::int n FROM students'))[0].n, 2);
      await app.query('ROLLBACK'); await app.end(); await c.end();
    });

    await tt.test('dirty data is reported, never guessed', async () => {
      const { t, school } = await seedSource();
      const col = `organizations/${school}/rec_students_and_classes_students`;
      const colS = `organizations/${school}/rec_students_and_classes_students`;
      await t.store.set(`${colS}/old1`, { fullName: 'Old Record', department: 'Chemistry', level: '999 Level', dateOfBirth: '31/02/2000', createdAt: new Date().toISOString() });
      await t.store.set(`organizations/${school}/rec_students_and_classes_departments/dup1`, { name: 'Maths', createdAt: new Date().toISOString() });
      await t.store.set(`organizations/${school}/rec_students_and_classes_departments/dup2`, { name: 'Maths', createdAt: new Date().toISOString() });
      await t.store.set(`${colS}/old2`, { fullName: 'Ambiguous Amy', department: 'Maths', createdAt: new Date().toISOString() });
      assert.ok(col);
      const c = await freshDb();
      const r = await run({ store: t.store, client: c, commit: true });
      assert.equal(r.ok, true, formatReport(r));
      const kinds = r.issueSummary;
      assert.equal(kinds.link_unresolved, 1); assert.equal(kinds.link_ambiguous, 1); assert.equal(kinds.value_changed >= 2, true);
      await c.query("SELECT set_config('app.platform','on',false)");
      const old = (await q(c, "SELECT department_id, level, date_of_birth, import_notes FROM students WHERE full_name='Old Record'"))[0];
      assert.equal(old.department_id, null); assert.equal(old.level, null); assert.equal(old.date_of_birth, null);
      assert.deepEqual(old.import_notes, { department: 'Chemistry', level: '999 Level', dateOfBirth: '31/02/2000' });
      await c.end();
    });

    await tt.test('refuses to run into a database that already has data', async () => {
      const { t } = await seedSource(); const c = await freshDb();
      await run({ store: t.store, client: c, commit: true });
      await assert.rejects(() => run({ store: t.store, client: c, commit: true }), /already holds/);
      assert.equal((await q(c, 'SELECT count(*)::int n FROM organizations'))[0].n, 2, 'first copy untouched');
      await c.end();
    });

    await tt.test('a mismatch blocks the commit', async () => {
      const { t } = await seedSource(); const c = await freshDb();
      // Sabotage: make the new database lose a row right after loading, as a real bug would.
      await c.query("CREATE FUNCTION drop_one() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$");
      await c.query("CREATE TRIGGER sabotage BEFORE INSERT ON employees FOR EACH ROW EXECUTE FUNCTION drop_one()");
      const r = await run({ store: t.store, client: c, commit: true });
      assert.equal(r.ok, false); assert.equal(r.committed, false);
      assert.match(formatReport(r), /MISMATCH FOUND/);
      assert.equal((await q(c, 'SELECT count(*)::int n FROM organizations'))[0].n, 0);
      await c.end();
    });

    await tt.test('an empty source migrates cleanly', async () => {
      const { MemoryStore } = require('../../src/store/memoryStore');
      const c = await freshDb();
      const r = await run({ store: new MemoryStore(), client: c, commit: true });
      assert.equal(r.ok, true, formatReport(r));
      await c.end();
    });
  } finally {
    await admin.end(); await pgServer.stop();
  }
});
