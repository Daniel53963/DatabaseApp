const test = require('node:test');
const assert = require('node:assert');
const request = require('supertest');
const { setup } = require('./helpers');
const { createApp } = require('../src/app');
const { MemoryStore } = require('../src/store/memoryStore');
const { TestAuth } = require('../src/auth/testAuth');

test('every response carries a request id; a safe caller id is kept, an unsafe one replaced', async () => {
  const t = setup();
  const a = await t.api.get('/api/v1/health');
  assert.match(a.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  const b = await t.api.get('/api/v1/health').set('X-Request-Id', 'client-req-12345');
  assert.equal(b.headers['x-request-id'], 'client-req-12345');
  const c = await t.api.get('/api/v1/health').set('X-Request-Id', 'bad id with spaces <script>');
  assert.notEqual(c.headers['x-request-id'], 'bad id with spaces <script>');
});

test('error responses include the request id and keep the standard envelope', async () => {
  const t = setup();
  const res = await t.api.get('/api/v1/me');
  assert.equal(res.status, 401);
  assert.equal(res.body.error.requestId, res.headers['x-request-id']);
  const nf = await t.api.get('/api/v1/nope');
  assert.equal(nf.status, 404);
  assert.ok(nf.body.error.requestId);
});

test('unexpected errors hide details but return the request id', async () => {
  const store = new MemoryStore();
  const app = createApp({ store, auth: new TestAuth(), config: { webApiKey: 'k', rateLimits: { global: 9999, register: 99 } } });
  store.list = async () => { throw new Error('secret db password leaked?'); };
  store.get = async () => { throw new Error('secret db password leaked?'); };
  const orig = console.error; const lines = []; console.error = (l) => lines.push(l);
  const res = await request(app).get('/api/v1/health/ready');
  assert.equal(res.status, 503);
  assert.equal(JSON.stringify(res.body).includes('secret'), false);
  const boom = await request(app).get('/api/v1/me').set('Authorization', 'Bearer test:u1:u1@x.com');
  console.error = orig;
  assert.equal(boom.status, 500);
  assert.equal(JSON.stringify(boom.body).includes('secret'), false);
  assert.ok(boom.body.error.requestId);
  assert.ok(lines.some((l) => l.includes(boom.body.error.requestId)));
});

test('readiness is ok when the database answers', async () => {
  const t = setup();
  const res = await t.api.get('/api/v1/health/ready');
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'ready');
});

test('request log lines have no query string, token or body', async () => {
  const lines = [];
  const app = createApp({ store: new MemoryStore(), auth: new TestAuth(), config: { webApiKey: 'k', requestLog: (l) => lines.push(l), rateLimits: { global: 9999, register: 99 } } });
  await request(app).post('/api/v1/organizations?token=abc123').set('Authorization', 'Bearer test:u9:u9@x.com').send({ name: 'Hidden Org Name', type: 'school', adminName: 'Zed' });
  const text = JSON.stringify(lines);
  assert.ok(lines.length >= 1);
  for (const bad of ['abc123', 'Hidden Org Name', 'Bearer', 'test:u9']) assert.equal(text.includes(bad), false, bad);
});
