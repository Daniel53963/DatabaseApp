// Phone-size check of Phase 4: load more, search, same-name links, and column matching on import.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const request = require('supertest');
const { randomUUID } = require('node:crypto');
const { createApp } = require('../src/app');
const { MemoryStore } = require('../src/store/memoryStore');
const { TestAuth } = require('../src/auth/testAuth');

(async () => {
  const store = new MemoryStore();
  const app = createApp({ store, auth: new TestAuth(), config: { webApiKey: 'k', rateLimits: { global: 100000, register: 1000 } } });
  const api = request(app); const token = 'test:boss:boss@example.com';
  const as = (m, p, b) => api[m](`/api/v1${p}`).set('Authorization', `Bearer ${token}`).send(b);
  const org = (await as('post', '/organizations', { name: 'Test School', type: 'school', adminName: 'Boss' })).body.organization.id;
  await as('put', '/modules/students_and_classes', { enabled: true });
  const M = 'students_and_classes';
  for (let i = 0; i < 120; i += 1) await store.set(`organizations/${org}/rec_${M}_students/${randomUUID()}`, { fullName: `Student ${String(i).padStart(3, '0')}`, createdAt: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(), updatedAt: new Date().toISOString() });
  await as('post', `/records/${M}/departments`, { name: 'Physics' });
  await as('post', `/records/${M}/departments`, { name: 'Physics' });
  const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch(); const problems = [];
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
  await ctx.addInitScript((t) => localStorage.setItem('datrix.session', JSON.stringify({ idToken: t, refreshToken: 'r', expiresAt: Date.now() + 3600e3, email: 'boss@example.com' })), token);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push(`pageerror ${e.message}`));
  const count = () => page.locator('ul.list .item').count();

  await page.goto(`${base}/#/m/${M}/students`);
  await page.waitForSelector('.item:has-text("Student 119")');
  assert.equal(await count(), 50); await page.waitForSelector('text=Showing 50, newest first');
  await page.click('button:has-text("Show more")'); await page.waitForSelector('text=Showing 100');
  await page.click('button:has-text("Show more")'); await page.waitForSelector('text=Showing 120');
  assert.equal(await count(), 120); assert.equal(await page.locator('button:has-text("Show more")').isHidden(), true);
  await page.screenshot({ path: 'shots/p4-list.png' });

  await page.fill('input[type=search]', 'student 007');
  await page.waitForSelector('text=1 match so far'); assert.equal(await count(), 1);
  await page.fill('input[type=search]', 'zzzz'); await page.waitForSelector('text=No matches');
  await page.fill('input[type=search]', ''); await page.waitForSelector('text=Showing 50');

  // same-name departments: the picker must show them apart and the right one must be saved
  await page.click('button:has-text("Add")');
  await page.fill('#f-fullName', 'Picker Test');
  await page.waitForFunction(() => document.querySelectorAll('#f-department option').length > 2);
  const labels = await page.$$eval('#f-department option', (o) => o.map((x) => x.textContent));
  assert.equal(labels.filter((l) => l.startsWith('Physics (')).length, 2, JSON.stringify(labels));
  await page.selectOption('#f-department', { index: 2 });
  await page.screenshot({ path: 'shots/p4-picker.png' });
  await page.click('.panel button[type=submit]'); await page.waitForSelector('text=added');
  const saved = (await store.list(`organizations/${org}/rec_${M}_students`)).find((r) => r.fullName === 'Picker Test');
  assert.ok(saved.departmentId, 'link id saved');

  // import: headings that do not match exactly
  await page.goto(`${base}/#/m/${M}/students`); await page.waitForSelector('.item');
  await page.click('button:has-text("Import")');
  await page.setInputFiles('.panel input[type=file]', { name: 'p.csv', mimeType: 'text/csv', buffer: Buffer.from('Name,Phone no,Junk\nImported One,0801,zzz\nImported Two,0802,yyy\n') });
  await page.waitForSelector('text=Check where each column');
  const guessed = await page.$$eval('.panel select', (s) => s.map((x) => x.selectedOptions[0].textContent));
  assert.equal(guessed[0].startsWith('Full name'), true, JSON.stringify(guessed));
  assert.equal(guessed[2], 'Skip this column');
  await page.waitForSelector('text=Row 1: Full name: Imported One');
  await page.screenshot({ path: 'shots/p4-import.png' });
  // break the mapping on purpose: skip the name column -> import must be blocked
  await page.selectOption('.panel select >> nth=0', '');
  await page.waitForSelector('text=Still needed: Full name');
  assert.equal(await page.locator('.panel button:has-text("Import 2 rows")').isDisabled(), true);
  await page.selectOption('.panel select >> nth=0', 'fullName');
  await page.click('.panel button:has-text("Import 2 rows")');
  await page.waitForSelector('.panel :text("2 added")');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `horizontal overflow ${overflow}`);
  await browser.close(); server.close();
  console.log('problems:', JSON.stringify(problems));
  assert.equal(problems.length, 0);
  console.log('PHASE 4 E2E PASSED');
})().catch((e) => { console.error('PHASE 4 E2E FAILED:', e.message); process.exit(1); });
