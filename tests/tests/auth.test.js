const { test } = require('node:test');
const assert = require('node:assert/strict');
const { setup } = require('./helpers');

test('health check is public', async () => {
  const { api } = setup();
  const res = await api.get('/api/v1/health');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ok');
});

test('protected routes reject missing, malformed and bad tokens', async () => {
  const { api } = setup();
  for (const header of [undefined, 'Bearer', 'Bearer garbage', 'Basic abc', 'Bearer test:']) {
    const req = api.get('/api/v1/me');
    if (header) req.set('Authorization', header);
    const res = await req;
    assert.equal(res.status, 401, `header: ${header}`);
  }
});

test('a signed-in user with no organization is told so', async () => {
  const { as } = setup();
  const res = await as('alice').get('/me');
  assert.equal(res.status, 200);
  assert.equal(res.body.state, 'none');
  assert.deepEqual(res.body.permissions, []);
  const org = await as('alice').get('/organization');
  assert.equal(org.status, 403);
  assert.equal(org.body.error.code, 'NO_ORGANIZATION');
});

test('registering creates the org, built-in roles and an admin', async () => {
  const { as, makeOrg, store } = setup();
  const orgId = await makeOrg('alice', 'Greenfield School', 'school');
  const me = await as('alice').get('/me');
  assert.equal(me.body.state, 'ok');
  assert.equal(me.body.organization.id, orgId);
  assert.equal(me.body.member.roleId, 'org_admin');
  assert.ok(me.body.permissions.includes('members.manage'));
  const roles = await store.list(`organizations/${orgId}/roles`);
  assert.deepEqual(roles.map((r) => r.id).sort(), ['manager', 'org_admin', 'staff', 'viewer']);
  const audit = await as('alice').get('/audit-logs');
  assert.equal(audit.body.entries[0].action, 'organization.created');
});

test('an account cannot create a second organization', async () => {
  const { as, makeOrg } = setup();
  await makeOrg('alice');
  const res = await as('alice').post('/organizations', { name: 'Second Org', type: 'shop', adminName: 'A' });
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, 'ALREADY_IN_ORGANIZATION');
});

test('registration validates input and rejects unknown fields', async () => {
  const { as } = setup();
  const bad = [
    { name: 'X', type: 'school', adminName: 'A' },
    { name: 'Good Name', type: 'spaceship', adminName: 'A' },
    { name: 'Good Name', type: 'school' },
    { name: 'Good Name', type: 'school', adminName: 'A', status: 'active' },
    { name: 'Good Name', type: 'school', adminName: 'A', orgId: 'someone-elses' },
  ];
  for (const body of bad) {
    const res = await as('alice').post('/organizations', body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  }
});

test('malformed JSON and oversized bodies get clean errors', async () => {
  const { api, auth } = setup();
  const token = auth.tokenFor('alice');
  const malformed = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json').send('{"name": ');
  assert.equal(malformed.status, 400);
  assert.equal(malformed.body.error.code, 'INVALID_JSON');
  const huge = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`)
    .send({ name: 'x'.repeat(20000), type: 'school', adminName: 'A' });
  assert.equal(huge.status, 413);
});

test('unknown routes return a JSON 404 and no stack traces leak', async () => {
  const { api } = setup();
  const res = await api.get('/api/v1/nope');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
  assert.equal(res.headers['x-powered-by'], undefined);
});

test('security headers are set', async () => {
  const { api } = setup();
  const res = await api.get('/api/v1/health');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.ok(res.headers['strict-transport-security']);
});

test('CORS only allows listed browser origins', async () => {
  const { api } = setup({ allowedOrigins: ['https://app.datrix.example'] });
  const ok = await api.get('/api/v1/health').set('Origin', 'https://app.datrix.example');
  assert.equal(ok.headers['access-control-allow-origin'], 'https://app.datrix.example');
  const bad = await api.get('/api/v1/health').set('Origin', 'https://evil.example');
  assert.equal(bad.headers['access-control-allow-origin'], undefined);
});

test('registration is rate limited', async () => {
  const { as } = setup({ rateLimits: { global: 10000, register: 3 } });
  const statuses = [];
  for (let i = 0; i < 5; i++) statuses.push((await as(`user${i}`).post('/organizations', { name: 'Bad', type: 'nope', adminName: 'A' })).status);
  assert.deepEqual(statuses, [400, 400, 400, 429, 429]);
});
