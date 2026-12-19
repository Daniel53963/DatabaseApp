// Looks at the dashboard and reports on a laptop screen and a phone, with seeded data.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const request = require('supertest');
const { createApp } = require('../src/app');
const { MemoryStore } = require('../src/store/memoryStore');
const { TestAuth } = require('../src/auth/testAuth');

(async () => {
  const auth = new TestAuth();
  const store = new MemoryStore();
  const app = createApp({ store, auth, config: { webApiKey: 'fake-key', rateLimits: { global: 100000, register: 1000 } } });
  const api = request(app);
  const token = 'test:boss:boss@example.com';
  const as = (m, p, b) => api[m](`/api/v1${p}`).set('Authorization', `Bearer ${token}`).send(b);
  await as('post', '/organizations', { name: 'Owutech Polytechnic', type: 'school', adminName: 'Daniel Boss' });
  for (const m of ['students_and_classes', 'attendance', 'staff_and_payroll']) await as('put', `/modules/${m}`, { enabled: true });
  for (const d of ['Computer Science', 'Statistics', 'Electrical Engineering', 'Mechanical Engineering', 'Information Technology']) await as('post', '/records/students_and_classes/departments', { name: d });
  await as('post', '/records/attendance/people', { fullName: 'Student 1' });
  const depts = ['Computer Science', 'Computer Science', 'Computer Science', 'Computer Science', 'Computer Science', 'Statistics', 'Statistics', 'Electrical Engineering', 'Mechanical Engineering', 'Information Technology', 'Information Technology'];
  const levels = ['ND I', 'ND I', 'ND II', 'ND I', 'HND I', 'ND II', 'ND I', 'ND I', 'ND II', 'ND I', 'HND I'];
  for (let i = 0; i < 11; i++) {
    const r = await as('post', '/records/students_and_classes/students', { fullName: `Student ${i + 1}`, department: depts[i], level: levels[i], status: i === 10 ? 'Graduated' : 'Active', gender: i % 2 ? 'Female' : 'Male' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  for (const [n, d] of [['Dr Ade', 'Computer Science'], ['Mrs Bello', 'Statistics'], ['Mr Eze', 'Electrical Engineering'], ['Dr Musa', 'Computer Science']]) await as('post', '/records/students_and_classes/lecturers', { fullName: n, department: d });
  for (let i = 0; i < 10; i++) await as('post', '/records/students_and_classes/courses', { code: `CSC${100 + i}`, title: `Course ${i}`, semester: i % 2 ? 'First' : 'Second' });
  for (const s of ['Present', 'Present', 'Absent', 'Late', 'Present']) await as('post', '/records/attendance/marks', { personName: 'Student 1', date: '2027-02-01', status: s });
  await as('post', '/records/staff_and_payroll/payruns', { period: 'January 2027', total: 1250000, status: 'Paid' });

  // owner dashboard data
  await store.set('platformAdmins/boss', { role: 'super_admin' });
  const types = ['shop', 'hospital', 'church', 'school', 'hotel', 'shop'];
  const plans = ['pro', 'basic', 'premium', 'free', 'pro', 'basic'];
  for (let i = 0; i < 6; i++) {
    const r = await api.post('/api/v1/organizations').set('Authorization', `Bearer test:u${i}:u${i}@x.com`).send({ name: `Customer ${i + 1}`, type: types[i], adminName: 'Admin' });
    const id = r.body.organization.id;
    const now = Date.now();
    await store.update(`organizations/${id}`, { createdAt: new Date(now - i * 25 * 86400000).toISOString(), plan: plans[i] === 'free' ? { id: 'free', expiresAt: null } : { id: plans[i], expiresAt: new Date(now + (i + 2) * 86400000).toISOString() } });
    if (plans[i] !== 'free') await store.set(`paymentIntents/p${i}`, { orgId: id, planId: plans[i], amountKobo: { basic: 500000, pro: 1500000, premium: 4000000 }[plans[i]], status: 'paid', paidAt: new Date(now - i * 20 * 86400000).toISOString() });
  }
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const problems = [];
  const run = async (name, viewport, extra = {}) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, ...extra });
    await ctx.addInitScript((t) => localStorage.setItem('datrix.session', JSON.stringify({ idToken: t, refreshToken: 'r', expiresAt: Date.now() + 3600e3, email: 'boss@example.com' })), token);
    const page = await ctx.newPage();
    page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(`${name}: ${m.text()}`); });
    page.on('pageerror', (e) => problems.push(`${name}: pageerror ${e.message}`));
    await page.goto(base);
    await page.waitForSelector('.stat');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `shots/d-${name}-home.png` });
    await page.click('a.tab:has-text("Reports")');
    await page.waitForSelector('.chart');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `shots/d-${name}-reports.png`, fullPage: name === 'phone' });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(overflow <= 0, `${name}: horizontal overflow ${overflow}`);
    const total = await page.textContent('.stat:has-text("Students") .stat-value');
    assert.equal(total.trim(), '11');
    if (name === 'laptop') {
      const sidebar = await page.$eval('.tabs', (el) => getComputedStyle(el).flexDirection);
      assert.equal(sidebar, 'column', 'sidebar layout on laptop');
      await page.click('button:has-text("Add")', { timeout: 100 }).catch(() => {});
    } else {
      const dir = await page.$eval('.tabs', (el) => getComputedStyle(el).flexDirection);
      assert.equal(dir, 'row', 'bottom tabs on phone');
    }
    await page.goto(base + '/#/m/students_and_classes/lecturers');
    await page.waitForSelector('.item:has-text("Dr Ade")');
    await page.click('button:has-text("Add")');
    await page.waitForSelector('.panel');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `shots/d-${name}-dialog.png` });
    await page.keyboard.press('Escape');
    await page.goto(base + '/#/billing');
    await page.waitForSelector('h2:has-text("Trial plan")');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `shots/d-${name}-billing.png`, fullPage: true });
    assert.ok((await page.textContent('main')).includes('Premium'), 'plans listed');
    await page.goto(base + '/#/m/students_and_classes/lecturers');
    await page.waitForSelector('.item:has-text("Dr Ade")');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('button:has-text("Export")')]);
    assert.equal(dl.suggestedFilename(), 'students_and_classes-lecturers.csv');
    // import a CSV and use the recycle bin
    await page.setInputFiles('input[type=file]', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('Full name,Department\nNew Lecturer,Statistics\n') }).catch(() => {});
    await page.click('button:has-text("Import")');
    await page.waitForSelector('.panel input[type=file]');
    await page.setInputFiles('.panel input[type=file]', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from('Full name,Department\nNew Lecturer,Statistics\n') });
    await page.waitForSelector('.panel :text("1 added")');
    await page.click('.panel button:has-text("Done")');
    await page.waitForSelector('.item:has-text("New Lecturer")');
    await page.goto(base + '/#/more');
    await page.click('button:has-text("Recycle bin")');
    await page.waitForSelector('.panel :text("bin is empty")');
    await page.goto(base + '/#/more');
    await page.reload(); // clears any open sheet
    await page.click('button:has-text("Platform console")');
    await page.waitForSelector('.item:has-text("Customer 3")');
    await page.waitForTimeout(400);
    await page.screenshot({ path: `shots/d-${name}-platform.png`, fullPage: true });
    assert.ok((await page.textContent('main')).includes('Control room'));
    await page.click('.item:has-text("Move data to PostgreSQL")');
    await page.waitForSelector('.report:has-text("Not set up yet")');
    await page.screenshot({ path: `shots/d-${name}-migration.png` });
    await page.reload();
    await ctx.close();
  };
  await run('laptop', { width: 1366, height: 800 });
  await run('phone', { width: 390, height: 780 }, { isMobile: true, hasTouch: true });
  await browser.close(); server.close();
  console.log('problems:', JSON.stringify(problems));
  assert.equal(problems.length, 0);
  console.log('DESKTOP E2E PASSED');
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
