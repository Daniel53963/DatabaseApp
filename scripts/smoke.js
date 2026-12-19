// Quick check of a running Datrix server: node scripts/smoke.js https://datrixapi.onrender.com
// Checks the health endpoints, that the web app and its config load, security headers, and that
// protected routes refuse anonymous calls. Prints PASS or FAIL for each. Needs no credentials.
const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const results = [];
const check = async (name, fn) => {
  try { await fn(); results.push([true, name]); } catch (e) { results.push([false, `${name} - ${e.message}`]); }
};
const must = (cond, msg) => { if (!cond) throw new Error(msg); };

(async () => {
  await check('GET /api/v1/health is ok', async () => { const r = await fetch(`${base}/api/v1/health`); must(r.ok && (await r.json()).status === 'ok', `status ${r.status}`); });
  await check('GET /api/v1/health/ready reaches the database', async () => { const r = await fetch(`${base}/api/v1/health/ready`); must(r.ok, `status ${r.status}`); });
  await check('response carries X-Request-Id', async () => { const r = await fetch(`${base}/api/v1/health`); must(r.headers.get('x-request-id'), 'missing header'); });
  await check('web app loads', async () => { const r = await fetch(base); must(r.ok && (await r.text()).includes('Datrix'), `status ${r.status}`); });
  await check('/config.js has a Firebase web key', async () => { const t = await (await fetch(`${base}/config.js`)).text(); must(/"apiKey":"[^"]+"/.test(t), 'apiKey is empty - set FIREBASE_WEB_API_KEY'); });
  await check('security headers present', async () => { const r = await fetch(base); must(r.headers.get('content-security-policy'), 'no CSP'); must(r.headers.get('x-content-type-options') === 'nosniff', 'no nosniff'); });
  await check('anonymous call to /me is refused (401)', async () => { const r = await fetch(`${base}/api/v1/me`); must(r.status === 401, `status ${r.status}`); });
  await check('anonymous call to /platform/overview is refused', async () => { const r = await fetch(`${base}/api/v1/platform/overview`); must([401, 403].includes(r.status), `status ${r.status}`); });
  await check('billing webhook rejects an unsigned call', async () => { const r = await fetch(`${base}/api/v1/billing/webhook`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }); must(r.status === 401, `status ${r.status}`); });
  await check('unknown origin gets no CORS permission', async () => { const r = await fetch(`${base}/api/v1/health`, { headers: { Origin: 'https://evil.example' } }); must(!r.headers.get('access-control-allow-origin'), 'CORS allowed an unknown origin'); });
  for (const [ok, name] of results) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  const failed = results.filter(([ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();
