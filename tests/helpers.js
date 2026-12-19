const request = require('supertest');
const { createApp } = require('../src/app');
const { MemoryStore } = require('../src/store/memoryStore');
const { TestAuth } = require('../src/auth/testAuth');

// Set DATRIX_TEST_PG (+ DATRIX_TEST_PG_ADMIN) to run the very same tests against a real PostgreSQL. See scripts/pg-dev-server.js.
let pgPool; let pgAdmin; let resetChain = Promise.resolve();
function makeStore() {
  if (!process.env.DATRIX_TEST_PG) return new MemoryStore();
  const { Pool } = require('pg');
  const { PostgresStore, ALL_TABLES } = require('../src/store/postgresStore');
  pgPool = pgPool || new Pool({ connectionString: process.env.DATRIX_TEST_PG, max: 4 });
  pgAdmin = pgAdmin || new Pool({ connectionString: process.env.DATRIX_TEST_PG_ADMIN, max: 1 });
  const store = new PostgresStore(pgPool);
  const core = ['audit_logs', 'usage_counters', 'invoices', 'payment_transactions', 'subscription_events', 'subscriptions', 'plan_entitlements', 'plans',
    'organization_modules', 'module_catalog', 'consent_records', 'platform_admins', 'organization_settings', 'organization_memberships', 'role_permissions', 'roles',
    'permissions', 'organizations', 'users', 'migration_map'];
  const reset = async () => {
    for (let i = 0; ; i += 1) {
      try { await pgAdmin.query(`TRUNCATE ${[...ALL_TABLES, ...core].join(', ')}`); return; } catch (e) { if (e.code !== '40P01' || i > 8) throw e; await new Promise((r) => setTimeout(r, 80)); }
    }
  };
  // Resets run one after another, even for tests that never touch the store.
  resetChain = resetChain.then(async () => { await reset(); await store.init(); });
  store.ready = resetChain;
  resetChain = resetChain.catch(() => {});
  return store;
}

function setup(config = {}) {
  const store = makeStore();
  const auth = new TestAuth();
  const app = createApp({ store, auth, config: { rateLimits: { global: 10000, register: 1000 }, ...config } });
  const api = request(app);

  // Returns a helper bound to one signed-in test user.
  const as = (uid) => {
    const token = auth.tokenFor(uid);
    const h = (r) => r.set('Authorization', `Bearer ${token}`);
    return {
      uid,
      get: (p) => h(api.get(`/api/v1${p}`)),
      post: (p, b) => h(api.post(`/api/v1${p}`)).send(b),
      put: (p, b) => h(api.put(`/api/v1${p}`)).send(b),
      patch: (p, b) => h(api.patch(`/api/v1${p}`)).send(b),
      delete: (p) => h(api.delete(`/api/v1${p}`)),
    };
  };

  // Creates an organization with `uid` as its admin and returns the org id.
  const makeOrg = async (uid, name = 'Test Org', type = 'school') => {
    const res = await as(uid).post('/organizations', { name, type, adminName: 'Admin' });
    if (res.status !== 201) throw new Error(`makeOrg failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.organization.id;
  };

  // Invites a member into the caller's org and returns the invited uid.
  const invite = async (adminUid, email, roleId) => {
    const res = await as(adminUid).post('/members', { email, displayName: email.split('@')[0], roleId });
    if (res.status !== 201) throw new Error(`invite failed: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body.member.uid;
  };

  return { app, api, store, auth, as, makeOrg, invite };
}

module.exports = { setup };
