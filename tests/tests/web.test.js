const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { setup } = require('./helpers');

test('web app is served with a strict content-security policy', async () => {
  const { api } = setup({ webApiKey: 'pub-key' });
  const res = await api.get('/');
  assert.equal(res.status, 200);
  assert.match(res.text, /<title>Datrix<\/title>/);
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/);
  assert.match(csp, /frame-ancestors 'none'/);
});

test('/config.js exposes only the public web key', async () => {
  const { api } = setup({ webApiKey: 'pub-key' });
  const res = await api.get('/config.js');
  assert.equal(res.status, 200);
  assert.match(res.headers['content-type'], /javascript/);
  assert.match(res.text, /"apiKey":"pub-key"/);
  assert.equal(res.headers['cache-control'], 'no-store');
});

test('only the web folder is served; source and secrets are not reachable', async () => {
  const { api } = setup();
  for (const p of ['/src/server.js', '/package.json', '/.env', '/../package.json', '/%2e%2e/package.json', '/firestore.rules']) {
    const res = await api.get(p);
    assert.notEqual(res.status, 200, p);
    assert.doesNotMatch(res.text || '', /firebase-admin|service_account/i, p);
  }
});

test('unknown API routes still return JSON 404', async () => {
  const { api } = setup();
  const res = await api.get('/api/v1/nope');
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, 'NOT_FOUND');
});

test('web files never use unsafe DOM sinks or inline handlers', () => {
  const dir = path.join(__dirname, '..', 'web');
  const js = fs.readFileSync(path.join(dir, 'app.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//, '');
  assert.doesNotMatch(js, /\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function/);
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.doesNotMatch(html, /\son\w+=|style=|<script>(?!<)/i);
});

test('icons and the install manifest are served', async () => {
  const { api } = setup();
  for (const [p, type] of [['/favicon.svg', /svg/], ['/icon-192.png', /png/], ['/icon-512.png', /png/], ['/apple-touch-icon.png', /png/], ['/manifest.webmanifest', /manifest\+json|json/]]) {
    const res = await api.get(p);
    assert.equal(res.status, 200, p);
    assert.match(res.headers['content-type'], type, p);
  }
  const manifest = JSON.parse((await api.get('/manifest.webmanifest')).text);
  assert.equal(manifest.short_name, 'Datrix');
});

test('privacy and terms pages are served and marked as drafts', async () => {
  const { api } = setup();
  for (const p of ['/privacy.html', '/terms.html']) {
    const res = await api.get(p);
    assert.equal(res.status, 200);
    assert.match(res.text, /Draft template/);
  }
});
