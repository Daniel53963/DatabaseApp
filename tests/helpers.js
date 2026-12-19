const request = require('supertest');
const { createApp } = require('../src/app');
const { MemoryStore } = require('../src/store/memoryStore');
const { TestAuth } = require('../src/auth/testAuth');

function setup(config = {}) {
  const store = new MemoryStore();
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
