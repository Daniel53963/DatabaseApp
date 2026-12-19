// Browser test at phone size. Real API + in-memory database; only Firebase sign-in REST is mocked.
const { chromium } = require('playwright');
const { createApp } = require('../src/app');
const { MemoryStore } = require('../src/store/memoryStore');
const { TestAuth } = require('../src/auth/testAuth');
const assert = require('node:assert/strict');

(async () => {
  const auth = new TestAuth();
  const store = new MemoryStore();
  store.docs.set('platformAdmins/chidex', { role: 'super_admin' });
  const app = createApp({ store, auth, config: { webApiKey: 'fake-key', rateLimits: { global: 10000, register: 1000 } } });
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const problems = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/status of 400/.test(m.text())) problems.push(m.text()); });
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));

  const users = new Map(); // email -> {uid,password}
  const mk = (email) => ({ idToken: `test:${email.split('@')[0]}:${email}`, refreshToken: 'r', expiresIn: '3600', email });
  await ctx.route('https://identitytoolkit.googleapis.com/**', async (route) => {
    const body = route.request().postDataJSON();
    const action = route.request().url().split(':').pop().split('?')[0];
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (action === 'signUp') {
      if (users.has(body.email)) return json(400, { error: { message: 'EMAIL_EXISTS' } });
      users.set(body.email, body.password); return json(200, mk(body.email));
    }
    if (action === 'signInWithPassword') {
      if (users.get(body.email) !== body.password) return json(400, { error: { message: 'INVALID_LOGIN_CREDENTIALS' } });
      return json(200, mk(body.email));
    }
    return json(200, {});
  });
  const step = async (n) => { await page.waitForTimeout(400); return page.screenshot({ path: `shots/${n}.png` }); };

  globalThis.__page = page;
  await page.goto(base);
  await page.waitForSelector('text=Welcome back');
  await step('1-signin');
  // wrong password for unknown user
  await page.fill('input[type=email]', 'chidex@example.com');
  await page.fill('input[type=password]', 'whatever123');
  await page.click('button[type=submit]');
  await page.waitForSelector('text=The email or password is not correct.');
  // sign up
  await page.click('text=Create a new account');
  await page.fill('input[type=email]', 'chidex@example.com');
  await page.fill('input[type=password]', 'short');
  await page.click('button[type=submit]');
  await page.waitForSelector('text=at least 8 characters.', { state: 'visible' });
  await page.fill('input[type=password]', 'longenough1');
  await page.click('button[type=submit]');
  await page.waitForSelector('text=Set up your organization');
  await step('2-create-org');
  // XSS payload as org name
  const evil = '<img src=x onerror=window.__pwned=1><script>window.__pwned=1</script>';
  await page.fill('input[autocomplete=organization]', evil);
  await page.click('button.choice:has-text("School")');
  await page.fill('input[autocomplete=name]', 'Chidex Owner');
  await page.click('button[type=submit]');
  await page.waitForSelector('.welcome');
  assert.equal(await page.evaluate(() => window.__pwned), undefined, 'XSS payload executed');
  assert.ok((await page.textContent('.welcome .org')).startsWith(evil), 'org name shown literally');
  await step('3-home-empty');
  // switch on module from suggested folder
  await page.click('.module-tile.m-students_and_classes');
  await page.click('.panel button:has-text("Switch on")');
  await page.waitForSelector('.module-tile.m-students_and_classes:not(.off)');
  await step('4-home-module');
  // members: add one
  await page.click('a.tab:has-text("Members")');
  await page.click('button:has-text("Add member")');
  await page.fill('.panel input[autocomplete=off]:not([type=email])', 'Ada Teacher');
  await page.fill('.panel input[type=email]', 'ada@example.com');
  await page.click('.panel button[type=submit]');
  await page.waitForSelector('text=Member added');
  await step('5-invite-link');
  await page.click('.panel button:has-text("Done")');
  await page.waitForSelector('text=Ada Teacher');
  assert.ok(!(await page.textContent('main')).includes('null'), 'stray null text');
  await step('6-members');
  // deactivate Ada
  await page.click('button.item:has-text("Ada Teacher")');
  await page.click('.panel button:has-text("Deactivate")');
  await page.click('.panel button:has-text("Deactivate")');
  await page.waitForSelector('.chip:has-text("Deactivated")');
  // activity
  await page.click('a.tab:has-text("Activity")');
  await page.waitForSelector('.timeline li');
  const lines = await page.$$eval('.timeline .t', (e) => e.map((x) => x.textContent));
  assert.ok(lines.some((l) => l.includes('added Ada Teacher')), lines.join('|'));
  assert.ok(lines.some((l) => l.includes('switched on')), lines.join('|'));
  await step('7-activity');
  // modules
  await page.click('a.tab:has-text("Modules")');
  await page.waitForSelector('.switch');
  await step('8-modules');
  // more -> roles -> new role sheet
  await page.click('a.tab:has-text("More")');
  await page.click('button:has-text("Roles and permissions")');
  await page.waitForSelector('text=Built in');
  await page.click('button:has-text("New role")');
  await step('9-new-role');
  await page.fill('.panel input[maxlength="50"]', 'Bursar');
  await page.check('#p-records\\.read');
  await page.click('.panel button:has-text("Create role")');
  await page.waitForSelector('button.item:has-text("Bursar")');

  // ---- records: open module, linked pick-lists, add, search, edit, delete ----
  await page.click('a.tab:has-text("Home")');
  await page.click('.module-tile.m-students_and_classes');
  await page.waitForSelector('text=No students yet');
  await step('10-records-empty');
  // a student needs a department that exists: first, the empty pick-list explains itself
  await page.click('button:has-text("Add")');
  await page.waitForSelector('text=No departments yet');
  await page.click('.panel button[type=submit]');
  await page.waitForSelector('text=Full name is required.');
  await page.click('.panel a:has-text("Add departments first")');
  await page.waitForSelector('text=No departments yet');
  await page.click('button:has-text("Add")');
  await page.fill('#f-name', 'Physics');
  await page.click('.panel button[type=submit]');
  await page.waitForSelector('.item:has-text("Physics")');
  await page.click('button.choice:has-text("Students")');
  await page.click('button:has-text("Add")');
  await page.fill('#f-fullName', 'Ngozi <b>Okafor</b>');
  await page.waitForFunction(() => [...document.querySelectorAll('#f-department option')].some((o) => o.textContent === 'Physics'));
  await page.selectOption('#f-department', { label: 'Physics' });
  await page.selectOption('#f-gender', 'Female');
  await page.fill('#f-dateOfBirth', '2014-05-09');
  await page.click('.panel button[type=submit]');
  await page.waitForSelector('.item:has-text("Ngozi <b>Okafor</b>")');
  await page.fill('input[type=search]', 'zzz');
  await page.waitForSelector('text=No matches');
  await page.fill('input[type=search]', 'physics');
  await page.waitForSelector('.item:has-text("Ngozi")');
  await step('11-records-list');
  await page.click('.item:has-text("Ngozi")');
  await page.waitForFunction(() => { const sel = document.querySelector('#f-department'); return sel.selectedOptions[0]?.textContent === 'Physics'; });
  await page.fill('#f-matricNo', 'ND/001');
  await step('12-record-edit');
  await page.click('.panel button[type=submit]');
  await page.waitForSelector('text=Changes saved');
  await page.click('button.choice:has-text("Classes")');
  await page.waitForSelector('text=No classes yet');
  await page.click('button.choice:has-text("Students")');
  await page.click('.item:has-text("Ngozi")');
  await page.click('.panel button:has-text("Delete")');
  await page.click('.panel button:has-text("Delete")');
  await page.waitForSelector('text=No students yet');
  assert.equal(await page.evaluate(() => window.__pwned), undefined);

  // ---- platform console ----
  await page.click('a.tab:has-text("More")');
  await page.click('button:has-text("Platform console")');
  await page.waitForSelector('.chip:has-text("Active")');
  await step('13-platform');
  await page.click('.item:has-text("onerror")');
  await page.click('.panel button:has-text("Suspend organization")');
  await page.waitForTimeout(500);
  await page.click('.panel button:text-is("Suspend")');
  await page.waitForSelector('.chip:has-text("Suspended")');
  await page.click('.item:has-text("onerror")');
  await page.click('.panel button:has-text("Reactivate organization")');
  await page.waitForTimeout(500);
  await page.click('.panel button:text-is("Reactivate")');
  await page.waitForSelector('.chip:has-text("Active")');
  await page.click('button:has-text("Close")');
  await page.waitForSelector('.welcome, .tabs');

  // sign out then sign back in
  await page.click('a.tab:has-text("More")');
  await page.click('button:has-text("Sign out")');
  await page.waitForSelector('text=Welcome back');
  await page.fill('input[type=email]', 'chidex@example.com');
  await page.fill('input[type=password]', 'longenough1');
  await page.click('button[type=submit]');
  await page.waitForSelector('.welcome');
  // reload keeps session
  await page.reload();
  await page.waitForSelector('.welcome');
  // no horizontal scroll
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, 'horizontal overflow ' + overflow);

  console.log('console problems:', JSON.stringify(problems));
  await browser.close(); server.close();
  assert.equal(problems.length, 0, 'console had errors/warnings');
  console.log('E2E PASSED');
})().catch(async (e) => { console.error('E2E FAILED:', e.message); try { await globalThis.__page.screenshot({ path: 'shots/fail.png' }); } catch {} process.exit(1); });
