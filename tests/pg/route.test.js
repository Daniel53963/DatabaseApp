// The schema installer and the owner's "Move data" screen, on a real PostgreSQL (embedded). Run with `npm run test:pg`.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
let Embedded; let Pool;
try { Embedded = require('embedded-postgres').default || require('embedded-postgres'); ({ Pool } = require('pg')); } catch { /* skipped */ }
const { setup } = require('../helpers');
const { applyMigrations } = require('../../src/db/migrator');

test('installer and move-data screen', { skip: !Embedded }, async (tt) => {
  const server = new Embedded({ databaseDir: path.join(process.env.HOME || '/tmp', `pgroute${Date.now()}`), user: 'postgres', password: 'pw', port: 54332, persistent: false });
  await server.initialise(); await server.start();
  const admin = new Pool({ connectionString: 'postgres://postgres:pw@localhost:54332/postgres', max: 1 });
  let n = 0;
  const freshPool = async () => {
    const name = `r${++n}`; await admin.query(`CREATE DATABASE ${name}`);
    return new Pool({ connectionString: `postgres://postgres:pw@localhost:54332/${name}`, max: 3 });
  };
  try {
    await tt.test('installer applies once and is safe to repeat', async () => {
      const pool = await freshPool();
      const first = await applyMigrations(pool);
      assert.deepEqual(first, ['001_core.sql', '002_domain.sql', '003_migration_map.sql']);
      assert.deepEqual(await applyMigrations(pool), []);
      assert.equal((await pool.query("SELECT count(*)::int n FROM information_schema.tables WHERE table_schema='public'")).rows[0].n, 54); // 52 + migration_map + schema_migrations
      await pool.end();
    });

    await tt.test('only the owner role can use it; practice saves nothing; saving needs the confirm words', async () => {
      const pool = await freshPool(); await applyMigrations(pool);
      const src = setup();
      // Build one app whose "Firestore" is the in-memory store we fill.
      const { createApp } = require('../../src/app');
      const { TestAuth } = require('../../src/auth/testAuth');
      const request = require('supertest');
      const auth = new TestAuth();
      const app = createApp({ store: src.store, auth, config: { rateLimits: { global: 10000, register: 1000 }, migration: { pool, source: src.store } } });
      const api = request(app);
      const call = (uid, m, p, b) => { const r = api[m](`/api/v1${p}`).set('Authorization', `Bearer ${auth.tokenFor(uid)}`); return b ? r.send(b) : r; };
      const mk = async (uid, name) => { const r = await call(uid, 'post', '/organizations', { name, type: 'school', adminName: 'A' }); assert.equal(r.status, 201); };
      await mk('o1', 'Moveable School');
      await src.store.set('platformAdmins/boss', { role: 'super_admin' });
      await src.store.set('platformAdmins/helper', { role: 'support_admin' });

      assert.equal((await call('o1', 'get', '/platform/migration')).status, 403);
      assert.equal((await call('helper', 'get', '/platform/migration')).status, 403);
      assert.equal((await call('boss', 'get', '/platform/migration')).body.available, true);

      const dry = await call('boss', 'post', '/platform/migration', { commit: false });
      assert.equal(dry.status, 200, JSON.stringify(dry.body)); assert.equal(dry.body.ok, true); assert.equal(dry.body.committed, false);
      assert.match(dry.body.text, /NOTHING was saved/);
      assert.equal((await pool.query('SELECT count(*)::int n FROM organizations')).rows[0].n, 0);

      assert.equal((await call('boss', 'post', '/platform/migration', { commit: true })).status, 400);
      assert.equal((await call('boss', 'post', '/platform/migration', { commit: true, confirm: 'yes' })).status, 400);
      assert.equal((await pool.query('SELECT count(*)::int n FROM organizations')).rows[0].n, 0);

      const real = await call('boss', 'post', '/platform/migration', { commit: true, confirm: 'MOVE MY DATA' });
      assert.equal(real.status, 200); assert.equal(real.body.committed, true);
      assert.equal((await pool.query('SELECT name FROM organizations')).rows[0].name, 'Moveable School');
      assert.equal((await call('boss', 'post', '/platform/migration', { commit: true, confirm: 'MOVE MY DATA' })).status, 500, 'a second move into a full database must fail, not duplicate');
      assert.equal((await pool.query('SELECT count(*)::int n FROM organizations')).rows[0].n, 1);
      const audits = await src.store.list('platformAuditLogs');
      assert.ok(audits.some((a) => a.action === 'migration.committed'));
      await pool.end();
    });

    await tt.test('screen says "not available" when no database is configured', async () => {
      const s = setup(); await s.store.set('platformAdmins/boss', { role: 'super_admin' });
      const r = await s.as('boss').get('/platform/migration');
      assert.equal(r.body.available, false);
      assert.equal((await s.as('boss').post('/platform/migration', { commit: false })).status, 409);
    });
  } finally { await admin.end(); await server.stop(); }
});
