/* Datrix web app. Plain JavaScript, no build step.
   Security notes:
   - Text from users or the server is only ever inserted with textContent (see h()), never innerHTML.
   - The page's content-security policy (set by the API) blocks inline and third-party scripts.
   - The sign-in token is kept in localStorage; it is short-lived and refreshed automatically. */
(() => {
  'use strict';

  const CFG = window.DATRIX_CONFIG || {};
  const API = `${CFG.apiBase || ''}/api/v1`;
  const IDP = 'https://identitytoolkit.googleapis.com/v1/accounts';
  const STS = 'https://securetoken.googleapis.com/v1/token';
  const root = document.getElementById('app');

  // ---------- small helpers ----------
  const LS = {
    get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage blocked */ } },
    del(k) { try { localStorage.removeItem(k); } catch { /* storage blocked */ } },
  };

  // Builds a DOM element. Strings become text nodes, so nothing is ever parsed as HTML.
  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid === null || kid === undefined || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  const ICONS = {
    home: ['M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
    users: ['M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20', 'M10 11.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z', 'M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.3', 'M15.5 4.7a3.5 3.5 0 0 1 0 6.6'],
    folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
    clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
    menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
    chart: ['M4 20V10', 'M10 20V4', 'M16 20v-7', 'M21 20H3'],
    cap: ['M2 9l10-5 10 5-10 5z', 'M6 11.5V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.5'],
    heart: ['M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z'],
    box: ['M3 8l9-5 9 5v8l-9 5-9-5z', 'M3 8l9 5 9-5', 'M12 13v8'],
    bed: ['M3 18V7', 'M3 14h18v4', 'M21 14v-2a3 3 0 0 0-3-3h-7v5'],
    gift: ['M4 11h16v9H4z', 'M3 8h18v3H3z', 'M12 8v12', 'M12 8c-2 0-4-.5-4-2.5S10 3 12 8c2-5 4-4.5 4-2.5S14 8 12 8z'],
    flag: ['M5 21V4', 'M5 4h13l-3 4 3 4H5'],
    wallet: ['M3 7a2 2 0 0 1 2-2h13v4', 'M3 7v11a2 2 0 0 0 2 2h15V9H5a2 2 0 0 1-2-2z', 'M16 14.5h.01'],
    check: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M8 12.5l3 3 5-6'],
  };
  function icon(name) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of ICONS[name]) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  let toastTimer;
  function toast(message, bad) {
    const el = document.getElementById('toast');
    el.textContent = message;
    el.className = `toast show${bad ? ' bad' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.className = 'toast'; }, 3200);
  }

  function initials(name) {
    const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
    return ((parts[0]?.[0] || '?') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
  }
  function hue(text) {
    let n = 0;
    for (const c of String(text)) n = (n * 31 + c.codePointAt(0)) >>> 0;
    return `h${n % 8}`;
  }
  function timeAgo(iso) {
    const secs = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (secs < 60) return 'just now';
    if (secs < 3600) return `${Math.floor(secs / 60)} min ago`;
    if (secs < 86400) return `${Math.floor(secs / 3600)} h ago`;
    if (secs < 7 * 86400) return `${Math.floor(secs / 86400)} d ago`;
    return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  // ---------- catalogs (labels only; the server enforces everything) ----------
  const ORG_TYPES = [
    ['school', 'School'], ['hospital', 'Hospital'], ['shop', 'Shop'], ['company', 'Company'],
    ['hotel', 'Hotel'], ['church', 'Church'], ['ngo', 'NGO'], ['other', 'Other'],
  ];
  const typeLabel = (t) => (ORG_TYPES.find(([id]) => id === t) || [, 'Organization'])[1];
  const PERMS = [
    ['organization.read', 'See organization details'],
    ['organization.manage', 'Rename the organization'],
    ['members.read', 'See members'],
    ['members.manage', 'Add members and change their role or status'],
    ['roles.read', 'See roles'],
    ['roles.manage', 'Create and edit custom roles'],
    ['modules.read', 'See modules'],
    ['modules.manage', 'Switch modules on or off'],
    ['audit.read', 'See the activity log'],
    ['records.read', 'View records inside modules'],
    ['records.write', 'Add and edit records inside modules'],
  ];
  const BUILTIN_ROLES = [
    { id: 'org_admin', name: 'Organization Admin', builtIn: true },
    { id: 'manager', name: 'Manager', builtIn: true },
    { id: 'staff', name: 'Staff', builtIn: true },
    { id: 'viewer', name: 'Viewer', builtIn: true },
  ];
  const AUTH_ERRORS = {
    EMAIL_EXISTS: 'This email already has an account. Try signing in instead.',
    INVALID_LOGIN_CREDENTIALS: 'The email or password is not correct.',
    INVALID_PASSWORD: 'The email or password is not correct.',
    EMAIL_NOT_FOUND: 'The email or password is not correct.',
    WEAK_PASSWORD: 'Use a password with at least 8 characters.',
    INVALID_EMAIL: 'Enter a valid email address.',
    MISSING_EMAIL: 'Enter your email address.',
    MISSING_PASSWORD: 'Enter your password.',
    USER_DISABLED: 'This account has been disabled.',
    TOO_MANY_ATTEMPTS_TRY_LATER: 'Too many attempts. Wait a few minutes and try again.',
    OPERATION_NOT_ALLOWED: 'Email sign-in is not switched on in Firebase yet.',
  };

  // ---------- session and network ----------
  let session = LS.get('datrix.session');
  const state = { me: null };
  let navSeq = 0;

  class ApiError extends Error {
    constructor(status, code, message) { super(message); this.status = status; this.code = code; }
  }

  function wakeBanner(on) { document.getElementById('wake').hidden = !on; }

  async function request(url, options) {
    const slow = setTimeout(() => wakeBanner(true), 3500);
    const abort = new AbortController();
    const hard = setTimeout(() => abort.abort(), 90000);
    try {
      return await fetch(url, { ...options, signal: abort.signal });
    } catch {
      throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Check your internet connection and try again.');
    } finally {
      clearTimeout(slow);
      clearTimeout(hard);
      wakeBanner(false);
    }
  }

  async function idp(action, body) {
    const res = await request(`${IDP}:${action}?key=${encodeURIComponent(CFG.apiKey)}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const raw = String(data?.error?.message || '');
      const key = raw.split(/[\s:]/)[0];
      let message = AUTH_ERRORS[key];
      if (!message && /API key/i.test(raw)) message = 'The Firebase web key is missing or wrong. Check FIREBASE_WEB_API_KEY on the server.';
      throw new ApiError(res.status, key || 'AUTH', message || 'Sign-in failed. Please try again.');
    }
    return data;
  }

  function saveSession(data) {
    session = {
      idToken: data.idToken || data.id_token,
      refreshToken: data.refreshToken || data.refresh_token,
      expiresAt: Date.now() + (Number(data.expiresIn || data.expires_in) || 3600) * 1000,
      email: data.email || session?.email || '',
    };
    LS.set('datrix.session', session);
  }

  async function getToken() {
    if (!session) throw new ApiError(401, 'NO_SESSION', 'Please sign in.');
    if (Date.now() < session.expiresAt - 60000) return session.idToken;
    const res = await request(`${STS}?key=${encodeURIComponent(CFG.apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken }),
    });
    if (!res.ok) { signOut('Your session ended. Please sign in again.'); throw new ApiError(401, 'NO_SESSION', 'Session ended.'); }
    saveSession(await res.json());
    return session.idToken;
  }

  async function api(method, path, body) {
    const token = await getToken();
    const res = await request(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401) { signOut('Your session ended. Please sign in again.'); }
      const e = data?.error || {};
      throw new ApiError(res.status, e.code || 'ERROR', e.message || 'Something went wrong. Please try again.');
    }
    return data;
  }

  async function loadMe() { state.me = await api('GET', '/me'); }

  function signOut(notice) {
    session = null;
    state.me = null;
    LS.del('datrix.session');
    navSeq++;
    location.hash = '';
    renderAuth('signin', notice);
  }

  const can = (perm) => !!state.me?.permissions?.includes(perm);

  // ---------- bottom sheets ----------
  function openSheet(title, build) {
    const previous = document.activeElement;
    const close = () => {
      document.removeEventListener('keydown', onKey);
      scrim.remove();
      previous?.focus?.();
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const panel = h('div', { class: 'panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'panel-head' },
        h('h2', null, title),
        h('button', { class: 'x', type: 'button', 'aria-label': 'Close', onclick: close }, '×')),
      build(close));
    const scrim = h('div', { class: 'scrim', onclick: (e) => { if (e.target === scrim) close(); } }, panel);
    document.body.append(scrim);
    document.addEventListener('keydown', onKey);
    (panel.querySelector('input, select, button.btn') || panel.querySelector('.x')).focus();
    return close;
  }

  function confirmSheet({ title, message, action, danger, onConfirm }) {
    return openSheet(title, (close) => {
      const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
      const go = h('button', { class: `btn block${danger ? ' danger' : ''}`, type: 'button' }, action);
      go.addEventListener('click', async () => {
        go.disabled = true;
        try { await onConfirm(); close(); } catch (e) { err.textContent = e.message; err.hidden = false; go.disabled = false; }
      });
      return h('div', null, h('p', { class: 'muted' }, message), h('div', { class: 'stack' }, err, go,
        h('button', { class: 'btn outline block', type: 'button', onclick: close }, 'Cancel')));
    });
  }

  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied'); return; } catch { /* fall through */ }
    const t = h('textarea', { 'aria-hidden': 'true' });
    t.value = text;
    document.body.append(t);
    t.select();
    try { document.execCommand('copy'); toast('Copied'); } catch { toast('Press and hold the link to copy it', true); }
    t.remove();
  }

  // Tells the stylesheet which kind of screen is showing, so a laptop gets the right layout.
  const setMode = (m) => { root.dataset.mode = m; };

  // ---------- signed-out screens ----------
  function renderAuth(mode, notice) {
    const signup = mode === 'signup';
    const reset = mode === 'reset';
    const email = h('input', { class: 'input', type: 'email', autocomplete: 'email', inputmode: 'email', required: true, autocapitalize: 'none' });
    const password = h('input', { class: 'input', type: 'password', autocomplete: signup ? 'new-password' : 'current-password', required: !reset, minlength: signup ? '8' : null });
    const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const info = h('div', { class: 'notice', hidden: !notice }, notice || '');
    const submit = h('button', { class: 'btn block', type: 'submit' }, reset ? 'Send reset email' : signup ? 'Create account' : 'Sign in');
    const reveal = h('button', { class: 'reveal', type: 'button', 'aria-label': 'Show password' }, 'Show');
    reveal.addEventListener('click', () => {
      const show = password.type === 'password';
      password.type = show ? 'text' : 'password';
      reveal.textContent = show ? 'Hide' : 'Show';
    });

    const form = h('form', { novalidate: true },
      info, err,
      h('label', { class: 'field' }, h('span', null, 'Email'), email),
      reset ? null : h('label', { class: 'field' }, h('span', null, 'Password'),
        h('div', { class: 'password-wrap' }, password, reveal),
        signup ? h('small', null, 'At least 8 characters.') : null),
      h('div', { class: 'stack' }, submit));

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      const mail = email.value.trim();
      if (!mail || (!reset && !password.value)) { err.textContent = 'Enter your email and password.'; err.hidden = false; return; }
      if (signup && password.value.length < 8) { err.textContent = AUTH_ERRORS.WEAK_PASSWORD; err.hidden = false; return; }
      submit.disabled = true;
      try {
        if (reset) {
          await idp('sendOobCode', { requestType: 'PASSWORD_RESET', email: mail });
          toast('If that email has an account, a reset link is on its way.');
          renderAuth('signin');
          return;
        }
        const data = await idp(signup ? 'signUp' : 'signInWithPassword', { email: mail, password: password.value, returnSecureToken: true });
        saveSession({ ...data, email: mail });
        // New accounts get a verification email. If it fails they can resend it later.
        if (signup) idp('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: data.idToken }).catch(() => {});
        await start();
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false; submit.disabled = false;
      }
    });

    const heading = reset ? 'Reset your password' : signup ? 'Create your account' : 'Welcome back';
    const lede = reset ? 'We will email you a link to choose a new password.'
      : signup ? 'Next you will set up your organization.' : 'Sign in to manage your organization.';
    setMode('auth');
    root.replaceChildren(
      h('div', { class: 'auth-hero' }, h('div', { class: 'wordmark' }, 'Datrix'),
        h('p', null, 'People, roles and records for your whole organization.')),
      h('div', { class: 'auth-sheet' },
        h('h1', null, heading), h('p', { class: 'lede' }, lede),
        !CFG.apiKey ? h('div', { class: 'form-error' }, 'This server has no Firebase web key yet. Set FIREBASE_WEB_API_KEY and redeploy.') : null,
        form,
        h('div', { class: 'stack' },
          reset ? h('button', { class: 'btn quiet', type: 'button', onclick: () => renderAuth('signin') }, 'Back to sign in') : [
            h('button', { class: 'btn quiet', type: 'button', onclick: () => renderAuth(signup ? 'signin' : 'signup') },
              signup ? 'I already have an account' : 'Create a new account'),
            signup ? null : h('button', { class: 'btn quiet', type: 'button', onclick: () => renderAuth('reset') }, 'Forgot your password?'),
          ])));
    email.focus();
  }

  function renderCreateOrg() {
    let kind = '';
    const name = h('input', { class: 'input', required: true, maxlength: '100', autocomplete: 'organization' });
    const you = h('input', { class: 'input', required: true, maxlength: '100', autocomplete: 'name' });
    const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
    const submit = h('button', { class: 'btn block', type: 'submit' }, 'Create organization');
    const verifyBox = h('div', { class: 'stack' });
    const buttons = ORG_TYPES.map(([id, label]) => {
      const b = h('button', { class: 'choice', type: 'button', 'aria-pressed': 'false' }, label);
      b.addEventListener('click', () => {
        kind = id;
        buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      });
      return b;
    });
    const form = h('form', { novalidate: true }, err,
      h('label', { class: 'field' }, h('span', null, 'Organization name'), name),
      h('div', { class: 'field' }, h('span', null, 'What kind of organization is it?'), h('div', { class: 'choices' }, buttons)),
      h('label', { class: 'field' }, h('span', null, 'Your name'), you),
      h('div', { class: 'stack' }, submit), verifyBox);
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.hidden = true;
      if (name.value.trim().length < 2 || !kind || !you.value.trim()) {
        err.textContent = 'Enter the organization name, choose a type, and enter your name.'; err.hidden = false; return;
      }
      submit.disabled = true;
      try {
        await api('POST', '/organizations', { name: name.value.trim(), type: kind, adminName: you.value.trim() });
        await loadMe();
        route();
      } catch (ex) {
        err.textContent = ex.message; err.hidden = false; submit.disabled = false;
        if (ex.code === 'EMAIL_NOT_VERIFIED') {
          verifyBox.replaceChildren(
            h('button', { class: 'btn outline block', type: 'button', onclick: async () => {
              try { await idp('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: await getToken() }); toast('Verification email sent. Check your spam folder too.'); } catch (e2) { toast(e2.message, true); }
            } }, 'Send the email again'),
            h('p', { class: 'muted' }, 'After you tap the link in the email, come back here and press Create organization again.'));
          session.expiresAt = 0; // forces a fresh sign-in token that knows the email is now verified
        }
      }
    });
    setMode('auth');
    root.replaceChildren(
      h('div', { class: 'auth-hero' }, h('div', { class: 'wordmark' }, 'Datrix'), h('p', null, 'One last step.')),
      h('div', { class: 'auth-sheet' }, h('h1', null, 'Set up your organization'),
        h('p', { class: 'lede' }, 'You will be its first administrator. You can add your team afterwards.'),
        form, h('div', { class: 'stack' }, state.me?.platformRole ? h('button', { class: 'btn outline block', type: 'button', onclick: renderPlatform }, 'Open platform console') : null, h('button', { class: 'btn quiet', type: 'button', onclick: () => signOut() }, 'Sign out'))));
    name.focus();
  }

  function renderBlocked(kind) {
    const suspended = kind === 'org_suspended';
    setMode('auth');
    root.replaceChildren(
      h('div', { class: 'auth-hero' }, h('div', { class: 'wordmark' }, 'Datrix')),
      h('div', { class: 'auth-sheet' },
        h('h1', null, suspended ? 'This organization is suspended' : 'Your account is deactivated'),
        h('p', { class: 'lede' }, suspended
          ? 'Access is paused. Contact Datrix support to find out why.'
          : 'Ask your organization administrator to reactivate your account.'),
        h('div', { class: 'stack' },
          h('button', { class: 'btn block', type: 'button', onclick: async () => { try { await loadMe(); route(); } catch (e) { toast(e.message, true); } } }, 'Check again'),
          h('button', { class: 'btn quiet', type: 'button', onclick: () => signOut() }, 'Sign out'))));
  }

  // ---------- signed-in frame ----------
  const TABS = [
    ['home', 'Home', 'home', () => true],
    ['reports', 'Reports', 'chart', () => can('records.read')],
    ['members', 'Members', 'users', () => can('members.read')],
    ['modules', 'Modules', 'folder', () => can('modules.read')],
    ['activity', 'Activity', 'clock', () => can('audit.read')],
    ['more', 'More', 'menu', () => true],
  ];
  const currentTab = () => {
    const id = (location.hash.replace(/^#\/?/, '') || 'home').split(/[/?]/)[0];
    const tab = TABS.find(([t, , , ok]) => t === id && ok());
    if (tab) return tab[0];
    if (id === 'roles' && can('roles.read')) return 'roles';
    if (id === 'billing' && can('organization.read')) return 'billing';
    if (id === 'm' && can('records.read')) return 'records';
    return 'home';
  };

  function renderApp() {
    const seq = ++navSeq;
    const tab = currentTab();
    const main = h('main', { class: 'page', id: 'main', tabindex: '-1' });
    const nav = h('nav', { class: 'tabs', 'aria-label': 'Main' },
      h('div', { class: 'brand' }, h('span', { class: 'brand-mark', 'aria-hidden': 'true' }, 'D'), 'Datrix'),
      TABS.filter(([, , , ok]) => ok()).map(([id, label, ic]) =>
        h('a', { class: 'tab', href: `#/${id}`, 'aria-current': (tab === id || ((tab === 'roles' || tab === 'billing') && id === 'more')) ? 'page' : null }, icon(ic), label)));
    setMode('app');
    root.replaceChildren(main, nav);
    VIEWS[tab](main, seq).catch((err) => {
      if (seq !== navSeq) return;
      if (['MEMBER_INACTIVE', 'ORG_SUSPENDED', 'NO_ORGANIZATION'].includes(err.code)) { loadMe().then(route).catch(() => {}); return; }
      main.replaceChildren(h('div', { class: 'empty-state' }, h('strong', null, 'Could not load this screen'), err.message,
        h('div', null, h('button', { class: 'btn', type: 'button', onclick: renderApp }, 'Try again'))));
    });
  }

  const alive = (seq) => seq === navSeq;
  const skeleton = () => [1, 2, 3].map(() => h('div', { class: 'skeleton' }));
  const pageHead = (title, action) => h('div', { class: 'page-head' },
    h('div', null, h('div', { class: 'org' }, state.me.organization.name), h('h1', null, title)), action || null);

  // ---------- Home ----------
  const MODULE_ICON = {
    students_and_classes: 'cap', patients_and_appointments: 'heart', inventory_and_sales: 'box', rooms_and_bookings: 'bed',
    members_and_giving: 'gift', projects_and_donors: 'flag', staff_and_payroll: 'wallet', attendance: 'check',
  };

  function summarySentence(rep, memberCount) {
    if (!rep) return 'Your workspace is ready. Pick a module below to start adding records.';
    const all = rep.modules.flatMap((m) => m.entities);
    const total = all.reduce((n, e) => n + e.total, 0);
    if (!total) return 'Nothing recorded yet. Open a module below and add your first record.';
    const fresh = all.reduce((n, e) => n + (e.recent || 0), 0);
    const top = [...all].sort((x, y) => y.total - x.total)[0];
    const base = `You have ${fmt(top.total)} ${top.total === 1 ? top.label.toLowerCase() : top.plural.toLowerCase()}`;
    const more = memberCount ? ` and ${memberCount} team member${memberCount === 1 ? '' : 's'}` : '';
    return `${base}${more}. ${fresh ? `${fmt(fresh)} new record${fresh === 1 ? ' was' : 's were'} added this week.` : 'Nothing new was added this week.'}`;
  }

  function kpiCard(entity, moduleId) {
    const open = () => { location.hash = `#/m/${moduleId}/${entity.id}`; };
    const r = entity.recent;
    const trend = r === null || r === undefined ? null
      : h('span', { class: `trend ${r > 0 ? 'up' : 'flat'}` }, r > 0 ? `+${fmt(r)} this week` : 'No change this week');
    const kids = [h('span', { class: 'stat-label' }, entity.plural), h('span', { class: 'stat-value' }, fmt(entity.total)), trend,
      entity.sum ? h('span', { class: 'stat-sub' }, `${entity.sum.label}: ${fmt(entity.sum.value)}`) : null].filter(Boolean);
    return h('button', { class: `card stat m-${moduleId}`, type: 'button', onclick: open }, kids);
  }

  async function viewHome(main, seq) {
    const { organization, member } = state.me;
    const roleName = member.roleId === 'org_admin' ? 'Organization Admin' : member.roleId.startsWith('custom_') ? 'Custom role' : (BUILTIN_ROLES.find((r) => r.id === member.roleId)?.name || member.roleId);
    const first = (member.displayName || '').split(' ')[0] || 'there';
    const lede = h('p', { class: 'lede' }, 'Loading your workspace…');
    const tiles = h('div', { class: 'section' }, h('div', { class: 'module-tiles' }, ...skeleton()));
    const kpis = h('div', { class: 'section', hidden: true });
    main.replaceChildren(
      h('div', { class: 'welcome' },
        h('div', { class: 'org' }, `${organization.name} · ${typeLabel(organization.type)}`),
        h('h1', null, `Welcome back, ${first}`),
        lede,
        h('div', { class: 'facts' }, h('span', { class: 'chip' }, roleName))),
      tiles, kpis);

    const [rep, members, modules] = await Promise.all([
      can('records.read') ? api('GET', '/reports/overview').catch(() => null) : null,
      can('members.read') ? api('GET', '/members?limit=100').catch(() => null) : null,
      can('modules.read') ? api('GET', '/modules').then((r) => r.modules).catch(() => []) : [],
    ]);
    if (!alive(seq)) return;
    const memberCount = members ? members.members.length : 0;
    lede.textContent = summarySentence(rep, memberCount);

    const byModule = Object.fromEntries((rep?.modules || []).map((m) => [m.id, m.entities]));
    const enabled = modules.filter((m) => m.enabled);
    const suggested = modules.filter((m) => !m.enabled && m.suggestedFor.includes(organization.type));
    const tile = (m) => {
      const counts = (byModule[m.id] || []).filter((e) => e.total > 0).slice(0, 2).map((e) => `${fmt(e.total)} ${e.total === 1 ? e.label.toLowerCase() : e.plural.toLowerCase()}`);
      const b = h('button', { class: `module-tile m-${m.id}${m.enabled ? '' : ' off'}`, type: 'button' },
        h('span', { class: 'tile-icon' }, icon(MODULE_ICON[m.id] || 'folder')),
        h('strong', null, m.name),
        h('span', { class: 'tile-sub' }, m.enabled ? (counts.join(' · ') || 'Nothing added yet') : (can('modules.manage') ? 'Tap to switch on' : 'Not switched on')));
      b.addEventListener('click', () => (m.enabled ? openModule(m) : can('modules.manage') ? switchOnSheet(m) : toast('Ask an administrator to switch this on.', true)));
      return b;
    };
    const shown = [...enabled, ...suggested];
    tiles.replaceChildren(shown.length
      ? h('div', { class: 'module-tiles' }, shown.map(tile))
      : h('div', { class: 'empty-state' }, h('strong', null, 'No modules yet'),
        'Modules are the parts your organization uses, like students, stock or bookings.',
        can('modules.read') ? h('div', null, h('a', { class: 'btn', href: '#/modules' }, 'Choose modules')) : null));

    const cards = (rep?.modules || []).flatMap((m) => m.entities.filter((e) => e.total > 0).map((e) => kpiCard(e, m.id))).slice(0, 8);
    if (cards.length) {
      kpis.replaceChildren(h('h2', null, 'At a glance'), h('div', { class: 'stats' }, cards),
        h('p', null, h('a', { class: 'btn quiet', href: '#/reports' }, 'See charts and reports')));
      kpis.hidden = false;
    }
  }

  function openModule(m) {
    if (!can('records.read')) { toast('Your role cannot view records.', true); return; }
    location.hash = `#/m/${m.id}`;
  }

  function switchOnSheet(m) {
    confirmSheet({
      title: `Switch on ${m.name}?`, message: `${m.description}. You can switch it off any time in Modules.`, action: 'Switch on',
      onConfirm: async () => { await api('PUT', `/modules/${m.id}`, { enabled: true }); await loadMe(); toast(`${m.name} switched on`); renderApp(); },
    });
  }


  // ---------- Records (one screen design for every module, driven by the server's field list) ----------
  function fieldInput(field, value, disabled) {
    const common = { class: 'input', id: `f-${field.key}`, disabled: disabled ? true : null };
    let el;
    if (field.type === 'longtext') el = h('textarea', { ...common, rows: '3', maxlength: '2000' });
    else if (field.type === 'ref') {
      // A pick-list of another record type. Its choices are filled in after the form opens.
      el = h('select', { class: 'select', id: common.id, disabled: common.disabled }, h('option', { value: '' }, 'Loading\u2026'));
      el.dataset.current = value ?? '';
      if (value) el.append(h('option', { value }, value));
    } else if (field.type === 'select') {
      el = h('select', { class: 'select', id: common.id, disabled: common.disabled },
        h('option', { value: '' }, field.required ? 'Choose…' : 'Not set'),
        field.options.map((o) => h('option', { value: o }, o)));
    } else {
      const types = { number: 'number', date: 'date', email: 'email', phone: 'tel' };
      el = h('input', { ...common, type: types[field.type] || 'text', maxlength: field.type === 'text' ? '200' : null,
        inputmode: field.type === 'number' ? 'decimal' : null, step: field.type === 'number' ? 'any' : null, autocomplete: 'off', autocapitalize: field.type === 'email' ? 'none' : null });
    }
    el.value = value ?? '';
    return el;
  }

  function recordSheet(mod, entityId, record) {
    const def = mod.entities[entityId];
    const editing = !!record;
    const writable = can('records.write');
    openSheet(editing ? def.label : `New ${def.label.toLowerCase()}`, (close) => {
      const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
      const inputs = def.fields.map((f) => ({ f, el: fieldInput(f, record?.[f.key], !writable) }));
      const save = h('button', { class: 'btn block', type: 'submit' }, editing ? 'Save changes' : `Add ${def.label.toLowerCase()}`);
      const hints = {};
      const form = h('form', { novalidate: true }, err,
        inputs.map(({ f, el }) => h('label', { class: 'field', for: el.id }, h('span', null, f.label + (f.required ? ' *' : '')), el,
          f.type === 'ref' ? (hints[f.key] = h('small', { hidden: true })) : null)),
        writable ? h('div', { class: 'stack' }, save) : h('p', { class: 'muted' }, 'Your role can view records but not change them.'));
      // Fill each pick-list from the records of the type it links to. Each choice is one record (by id), so
      // two records with the same name can be told apart.
      for (const { f, el } of inputs.filter((i) => i.f.type === 'ref')) {
        const target = mod.entities[f.ref];
        el.dataset.currentId = record?.[`${f.key}Id`] || '';
        api('GET', `/records/${mod.id}/${f.ref}/options`).then(({ items, options }) => {
          const current = el.dataset.current;
          const list = items || options.map((label) => ({ id: label, label, hint: '' }));
          el._labels = Object.fromEntries(list.map((i) => [i.id, i.label]));
          const sameName = list.filter((i) => i.label === current);
          let selected = '';
          if (el.dataset.currentId && el._labels[el.dataset.currentId]) selected = el.dataset.currentId;
          else if (sameName.length === 1) selected = sameName[0].id;
          const keep = current && !selected; // an old link we cannot match to exactly one record: leave it alone unless changed
          el.replaceChildren(
            h('option', { value: '' }, f.required ? 'Choose\u2026' : 'Not set'),
            keep ? h('option', { value: '__keep' }, sameName.length > 1 ? `${current} (more than one match: choose one)` : `${current} (old link)`) : null,
            ...list.map((i) => h('option', { value: i.id }, i.hint ? `${i.label} (${i.hint})` : i.label)));
          el.value = keep ? '__keep' : selected;
          if (!list.length) {
            hints[f.key].replaceChildren(`No ${target.plural.toLowerCase()} yet. `, h('a', { href: `#/m/${mod.id}/${f.ref}`, onclick: close }, `Add ${target.plural.toLowerCase()} first`));
            hints[f.key].hidden = false;
          }
        }).catch(() => {
          el.replaceChildren(h('option', { value: '__keep' }, el.dataset.current || 'Could not load the list'));
          el.value = '__keep';
        });
      }
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.hidden = true;
        const body = {};
        for (const { f, el } of inputs) {
          if (f.type === 'ref') {
            if (el.value === '__keep') continue; // unchanged old link
            if (!el.value) { if (f.required) { err.textContent = `${f.label} is required.`; err.hidden = false; el.focus(); return; } if (editing) body[f.key] = ''; continue; }
            body[f.key] = el._labels?.[el.value] ?? el.value; body[`${f.key}Id`] = el.value;
            continue;
          }
          const v = el.value.trim();
          if (f.required && !v) { err.textContent = `${f.label} is required.`; err.hidden = false; el.focus(); return; }
          if (f.type === 'number') { if (v !== '') body[f.key] = Number(v); else if (editing && !f.required) body[f.key] = null; }
          else if (v !== '' || (editing && !f.required)) body[f.key] = v;
        }
        save.disabled = true;
        try {
          const url = `/records/${mod.id}/${entityId}`;
          if (editing) await api('PATCH', `${url}/${record.id}`, body); else await api('POST', url, body);
          close(); toast(editing ? 'Changes saved' : `${def.label} added`); renderApp();
        } catch (ex) { err.textContent = ex.message; err.hidden = false; save.disabled = false; }
      });
      const remove = editing && writable ? h('button', { class: 'btn danger block', type: 'button', onclick: () => {
        close();
        confirmSheet({ title: `Delete this ${def.label.toLowerCase()}?`, message: 'This cannot be undone.', action: 'Delete', danger: true,
          onConfirm: async () => { await api('DELETE', `/records/${mod.id}/${entityId}/${record.id}`); toast(`${def.label} deleted`); renderApp(); } });
      } }, 'Delete') : null;
      if (remove) form.querySelector('.stack').append(remove);
      return form;
    });
  }

  function cellText(def, field, record) {
    const v = record[field];
    if (v === undefined || v === null || v === '') return '';
    const meta = def.fields.find((x) => x.key === field);
    return meta && meta.type === 'number' ? Number(v).toLocaleString() : String(v);
  }

  async function viewRecords(main, seq) {
    const [, moduleId, entityParam] = location.hash.replace(/^#\/?/, '').split('/');
    main.replaceChildren(h('div', { class: 'page-head' }, h('h1', null, '…')), ...skeleton());
    if (!can('modules.read')) throw new ApiError(403, 'FORBIDDEN', 'Your role cannot open modules.');
    const { modules } = await api('GET', '/modules');
    if (!alive(seq)) return;
    const mod = modules.find((m) => m.id === moduleId);
    if (!mod || !mod.enabled) {
      main.replaceChildren(pageHead('Not available'), h('div', { class: 'empty-state' }, 'This module is not switched on.', h('div', null, h('a', { class: 'btn', href: '#/home' }, 'Back to home'))));
      return;
    }
    const entityId = Object.hasOwn(mod.entities, entityParam) ? entityParam : Object.keys(mod.entities)[0];
    const def = mod.entities[entityId];
    const PAGE = 50;
    let records = []; let cursor = null; let truncated = false; let q = ''; let loadSeq = 0;
    const fetchPage = async (reset) => {
      const params = new URLSearchParams({ limit: String(PAGE) });
      if (!reset && cursor) params.set('cursor', cursor);
      if (q) params.set('q', q);
      return api('GET', `/records/${mod.id}/${entityId}?${params}`);
    };
    const first = await fetchPage(true);
    if (!alive(seq)) return;
    records = first.records; cursor = first.nextCursor; truncated = !!first.truncated;

    const search = h('input', { class: 'input', type: 'search', placeholder: `Search ${def.plural.toLowerCase()}`, 'aria-label': 'Search', autocomplete: 'off' });
    const list = h('ul', { class: 'list' });
    const status = h('p', { class: 'muted' });
    const moreBtn = h('button', { class: 'btn block quiet', type: 'button', hidden: true });
    const empty = h('div', { class: 'empty-state' });
    const draw = () => {
      list.replaceChildren(...records.map((r) => {
        const title = cellText(def, def.title, r) || '(no name)';
        const sub = cellText(def, def.subtitle, r);
        return h('li', null, h('button', { class: 'item', type: 'button', onclick: () => recordSheet(mod, entityId, r) },
          h('span', { class: `avatar ${hue(title)}`, 'aria-hidden': 'true' }, initials(title)),
          h('span', { class: 'grow' }, h('div', { class: 't' }, title), sub ? h('div', { class: 's' }, sub) : null),
          h('span', { class: 'chev', 'aria-hidden': 'true' }, '›')));
      }));
      empty.hidden = records.length > 0;
      empty.replaceChildren(...(q
        ? [h('strong', null, 'No matches'), truncated ? 'Looked through the newest 2,000 records.' : '']
        : [h('strong', null, `No ${def.plural.toLowerCase()} yet`), can('records.write') ? `Tap Add to create the first ${def.label.toLowerCase()}.` : 'Nothing has been added yet.']));
      moreBtn.hidden = !cursor;
      moreBtn.textContent = q ? (truncated ? 'Search older records' : 'Show more matches') : 'Show more';
      status.hidden = !records.length;
      status.textContent = q ? `${records.length} match${records.length === 1 ? '' : 'es'} so far` : `Showing ${records.length}${cursor ? ', newest first' : ''}`;
    };
    const run = async (reset) => {
      const mine = ++loadSeq;
      moreBtn.disabled = true;
      try {
        const r = await fetchPage(reset);
        if (mine !== loadSeq || !alive(seq)) return;
        records = reset ? r.records : records.concat(r.records); cursor = r.nextCursor; truncated = !!r.truncated;
        draw();
      } catch (e) { toast(e.message, true); } finally { moreBtn.disabled = false; }
    };
    moreBtn.addEventListener('click', () => run(false));
    let timer;
    search.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => { const next = search.value.trim().length >= 2 ? search.value.trim() : ''; if (next !== q) { q = next; run(true); } }, 300);
    });
    const importBtn = can('records.write') ? h('button', { class: 'btn small ghost', type: 'button', onclick: () => importSheet(mod, entityId, def) }, 'Import') : null;
    const printBtn = h('button', { class: 'btn small ghost', type: 'button', onclick: () => window.print() }, 'Print');
    const exportBtn = h('button', { class: 'btn small ghost', type: 'button', onclick: () => exportCsv(mod.id, entityId) }, 'Export');
    const add = can('records.write') ? h('button', { class: 'btn small', type: 'button', onclick: () => recordSheet(mod, entityId, null) }, 'Add') : null;
    const switcher = Object.entries(mod.entities).length > 1
      ? h('div', { class: 'section' }, h('div', { class: 'choices' }, Object.entries(mod.entities).map(([id, e]) =>
        h('button', { class: 'choice', type: 'button', 'aria-pressed': String(id === entityId), onclick: () => { location.hash = `#/m/${mod.id}/${id}`; } }, e.plural))))
      : null;
    main.replaceChildren(...[
      h('div', { class: 'page-head' }, h('div', null, h('a', { class: 'org', href: '#/home' }, '‹ Home'), h('h1', null, mod.name)), add),
      h('div', { class: 'section row-actions' }, printBtn, exportBtn, importBtn),
      switcher,
      h('div', { class: 'section' }, search),
      list,
      h('div', { class: 'section' }, empty),
      h('div', { class: 'section' }, status, moreBtn),
    ].filter(Boolean));
    draw();
  }


  // ---------- Charts (drawn as plain SVG; colours come from the stylesheet, so no inline styles) ----------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, ...kids) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, String(v));
    el.append(...kids.filter(Boolean));
    return el;
  }
  const fmt = (n) => Number(n).toLocaleString(undefined, { maximumFractionDigits: 2 });

  function donut(items) {
    const total = items.reduce((n, i) => n + i.count, 0);
    let used = 0;
    const slices = items.map((it, idx) => {
      const pct = (it.count / total) * 100;
      const c = svgEl('circle', { class: `slice c${idx % 8}`, cx: 21, cy: 21, r: 15.9155, fill: 'none', 'stroke-width': 7,
        'stroke-dasharray': `${pct} ${100 - pct}`, 'stroke-dashoffset': 25 - used, transform: 'rotate(0 21 21)' });
      used += pct;
      return c;
    });
    const label = svgEl('text', { x: 21, y: 22.5, 'text-anchor': 'middle', class: 'donut-total' }, document.createTextNode(fmt(total)));
    return svgEl('svg', { class: 'donut', viewBox: '0 0 42 42', role: 'img', 'aria-label': `Total ${fmt(total)}` }, ...slices, label);
  }

  function bars(items) {
    const max = Math.max(...items.map((i) => i.count));
    return h('ul', { class: 'bars' }, items.map((it, idx) => h('li', null,
      h('div', { class: 'bar-row' }, h('span', { class: 'bar-label' }, it.label), h('span', { class: 'bar-count' }, fmt(it.count))),
      svgEl('svg', { class: 'bar', viewBox: '0 0 100 8', preserveAspectRatio: 'none', 'aria-hidden': 'true' },
        svgEl('rect', { class: 'bar-bg', width: 100, height: 8, rx: 4 }),
        svgEl('rect', { class: `fill c${idx % 8}`, width: Math.max(2, (it.count / max) * 100), height: 8, rx: 4 })))));
  }

  function chartCard(group) {
    const items = group.items;
    const useDonut = items.length >= 2 && items.length <= 5;
    const legend = h('ul', { class: 'legend' }, items.map((it, idx) => h('li', null, h('span', { class: `swatch c${idx % 8}`, 'aria-hidden': 'true' }), h('span', { class: 'bar-label' }, it.label), h('b', null, fmt(it.count)))));
    return h('section', { class: 'card chart' }, h('h3', null, group.label),
      useDonut ? h('div', { class: 'donut-wrap' }, donut(items), legend) : bars(items));
  }

  function statCard(entity, moduleId) {
    const open = () => { location.hash = `#/m/${moduleId}/${entity.id}`; };
    const kids = [h('span', { class: 'stat-label' }, entity.plural), h('span', { class: 'stat-value' }, fmt(entity.total))];
    if (entity.sum) kids.push(h('span', { class: 'stat-sub' }, `${entity.sum.label}: ${fmt(entity.sum.value)}`));
    return can('records.read') ? h('button', { class: 'card stat', type: 'button', onclick: open }, kids) : h('div', { class: 'card stat' }, kids);
  }

  async function viewReports(main, seq) {
    main.replaceChildren(pageHead('Reports'), ...skeleton());
    const report = await api('GET', '/reports/overview');
    if (!alive(seq)) return;
    if (!report.modules.length) {
      main.replaceChildren(pageHead('Reports'), h('div', { class: 'empty-state' }, h('strong', null, 'Nothing to report yet'),
        'Switch on a module and add some records. Totals and charts appear here.',
        can('modules.read') ? h('div', null, h('a', { class: 'btn', href: '#/modules' }, 'Choose modules')) : null));
      return;
    }
    const sampled = report.modules.some((m) => m.entities.some((e) => e.sampled));
    main.replaceChildren(...[
      pageHead('Reports', h('button', { class: 'btn small ghost', type: 'button', onclick: () => window.print() }, 'Print / PDF')),
      ...report.modules.flatMap((m) => {
        const withData = m.entities.filter((e) => e.total > 0);
        return [
          h('div', { class: 'section' }, h('h2', null, m.name)),
          h('div', { class: 'stats' }, m.entities.map((e) => statCard(e, m.id))),
          withData.some((e) => e.groups.length)
            ? h('div', { class: 'charts' }, withData.flatMap((e) => e.groups.map((g) => {
              const card = chartCard({ ...g, label: `${e.plural} by ${g.label.toLowerCase()}` });
              return card;
            })))
            : h('div', { class: 'section' }, h('p', { class: 'muted' }, 'Charts appear once you add records.')),
        ];
      }),
      sampled ? h('div', { class: 'section' }, h('p', { class: 'muted' }, 'Charts and sums use the newest 500 records of each type. Totals count everything.')) : null,
      h('div', { class: 'section' }, h('p', { class: 'muted small' }, `Updated ${timeAgo(report.generatedAt)}. Reports refresh within a minute of any change.`)),
    ].filter(Boolean));
  }

  // ---------- Members ----------
  async function loadRoles() {
    try { return (await api('GET', '/roles')).roles; } catch { return BUILTIN_ROLES; }
  }
  const assignable = (role) => !role.permissions || role.permissions.every((p) => state.me.permissions.includes(p));

  async function viewMembers(main, seq) {
    main.replaceChildren(pageHead('Members'), ...skeleton());
    const [{ members }, roles] = await Promise.all([api('GET', '/members?limit=100'), loadRoles()]);
    if (!alive(seq)) return;
    const roleName = (id) => roles.find((r) => r.id === id)?.name || 'Unknown role';
    const invite = can('members.manage') ? h('button', { class: 'btn small', type: 'button', onclick: () => inviteSheet(roles) }, 'Add member') : null;
    main.replaceChildren(pageHead('Members', invite),
      h('ul', { class: 'list' }, members.map((m) => {
        const row = [
          h('span', { class: `avatar ${hue(m.email)}`, 'aria-hidden': 'true' }, initials(m.displayName)),
          h('span', { class: 'grow' }, h('div', { class: 't' }, m.displayName), h('div', { class: 's' }, m.email)),
          m.status === 'active' ? h('span', { class: 'chip' }, roleName(m.roleId)) : h('span', { class: 'chip muted' }, 'Deactivated'),
        ];
        const editable = can('members.manage') && m.uid !== state.me.uid;
        return h('li', null, editable
          ? h('button', { class: `item${m.status === 'active' ? '' : ' off'}`, type: 'button', onclick: () => memberSheet(m, roles) }, row)
          : h('div', { class: `item${m.status === 'active' ? '' : ' off'}` }, row));
      })),
      ...(members.length === 1 ? [h('div', { class: 'empty-state' }, 'You are the only member so far. Add your team to give them access.')] : []));
  }

  function inviteSheet(roles) {
    const choices = roles.filter(assignable);
    openSheet('Add a member', (close) => {
      const name = h('input', { class: 'input', required: true, maxlength: '100', autocomplete: 'off' });
      const email = h('input', { class: 'input', type: 'email', required: true, inputmode: 'email', autocapitalize: 'none', autocomplete: 'off' });
      const role = h('select', { class: 'select' }, choices.map((r) => h('option', { value: r.id, selected: r.id === 'staff' ? true : null }, r.name)));
      const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
      const go = h('button', { class: 'btn block', type: 'submit' }, 'Add member');
      const form = h('form', { novalidate: true }, err,
        h('label', { class: 'field' }, h('span', null, 'Name'), name),
        h('label', { class: 'field' }, h('span', null, 'Email'), email),
        h('label', { class: 'field' }, h('span', null, 'Role'), role,
          h('small', null, 'You can only give roles that do not exceed your own permissions.')),
        h('div', { class: 'stack' }, go));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        err.hidden = true;
        if (!name.value.trim() || !email.value.trim()) { err.textContent = 'Enter the name and email.'; err.hidden = false; return; }
        go.disabled = true;
        try {
          const res = await api('POST', '/members', { displayName: name.value.trim(), email: email.value.trim().toLowerCase(), roleId: role.value });
          close();
          linkSheet(res.member.displayName, res.passwordSetupLink, res.emailSent, res.member.email);
          renderApp();
        } catch (ex) { err.textContent = ex.message; err.hidden = false; go.disabled = false; }
      });
      return form;
    });
  }

  function linkSheet(name, link, emailSent, email) {
    openSheet('Member added', (close) => h('div', null,
      emailSent
        ? h('p', { class: 'muted' }, `We emailed ${email} a link to choose a password. Ask ${name} to check the inbox and the spam folder.`)
        : h('p', { class: 'muted' }, `We could not send the email, so send this link to ${name} yourself.`),
      h('p', { class: 'muted' }, 'Backup link, shown only once:'),
      h('div', { class: 'linkbox' }, link),
      h('div', { class: 'stack' },
        h('button', { class: 'btn block', type: 'button', onclick: () => copyText(link) }, 'Copy link'),
        navigator.share ? h('button', { class: 'btn outline block', type: 'button', onclick: () => navigator.share({ title: 'Join Datrix', text: 'Choose your Datrix password', url: link }).catch(() => {}) }, 'Share') : null,
        h('button', { class: 'btn quiet', type: 'button', onclick: close }, 'Done'))));
  }

  function memberSheet(m, roles) {
    const choices = roles.filter((r) => assignable(r) || r.id === m.roleId);
    openSheet(m.displayName, (close) => {
      const role = h('select', { class: 'select' }, choices.map((r) => h('option', { value: r.id, selected: r.id === m.roleId ? true : null }, r.name)));
      const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
      const save = h('button', { class: 'btn block', type: 'button' }, 'Save role');
      save.addEventListener('click', async () => {
        if (role.value === m.roleId) { close(); return; }
        save.disabled = true; err.hidden = true;
        try { await api('PATCH', `/members/${m.uid}`, { roleId: role.value }); close(); toast('Role updated'); renderApp(); }
        catch (ex) { err.textContent = ex.message; err.hidden = false; save.disabled = false; }
      });
      const active = m.status === 'active';
      const toggle = h('button', { class: `btn block ${active ? 'danger' : 'outline'}`, type: 'button' }, active ? 'Deactivate' : 'Reactivate');
      toggle.addEventListener('click', () => {
        const apply = async () => { await api('PATCH', `/members/${m.uid}`, { status: active ? 'inactive' : 'active' }); toast(active ? 'Member deactivated' : 'Member reactivated'); renderApp(); };
        if (!active) { apply().then(close).catch((ex) => { err.textContent = ex.message; err.hidden = false; }); return; }
        close();
        confirmSheet({ title: `Deactivate ${m.displayName}?`, message: 'They will be signed out and lose access straight away. You can reactivate them later.', action: 'Deactivate', danger: true, onConfirm: apply });
      });
      return h('div', null, h('p', { class: 'muted' }, m.email), h('br'), err,
        h('label', { class: 'field' }, h('span', null, 'Role'), role),
        h('div', { class: 'stack' }, save, toggle));
    });
  }

  // ---------- Modules ----------
  async function viewModules(main, seq) {
    main.replaceChildren(pageHead('Modules'), ...skeleton());
    const { modules } = await api('GET', '/modules');
    if (!alive(seq)) return;
    const manage = can('modules.manage');
    main.replaceChildren(pageHead('Modules'),
      h('div', { class: 'section' }, h('p', { class: 'muted' }, 'Switch on only what your organization needs. Each one becomes a folder on your home screen.')),
      h('ul', { class: 'list' }, modules.map((m) => {
        const sw = h('button', { class: 'switch', type: 'button', role: 'switch', 'aria-checked': String(m.enabled), 'aria-label': m.name, disabled: manage ? null : true });
        sw.addEventListener('click', async () => {
          const next = sw.getAttribute('aria-checked') !== 'true';
          sw.setAttribute('aria-checked', String(next)); sw.disabled = true;
          try { await api('PUT', `/modules/${m.id}`, { enabled: next }); await loadMe(); toast(`${m.name} switched ${next ? 'on' : 'off'}`); }
          catch (ex) { sw.setAttribute('aria-checked', String(!next)); toast(ex.message, true); }
          sw.disabled = false;
        });
        return h('li', null, h('div', { class: `item m-${m.id}` },
          h('span', { class: 'dot-tab', 'aria-hidden': 'true' }),
          h('span', { class: 'grow' }, h('div', { class: 't' }, m.name), h('div', { class: 's' }, m.description)), sw));
      })));
  }

  // ---------- Activity ----------
  const prettyType = (t) => String(t || 'a module').split('.').pop().replace(/_/g, ' ');

  function describe(e, names, moduleNames) {
    const who = names[e.actorUid] || 'Someone';
    const target = names[e.targetId] || 'a member';
    const mod = moduleNames[e.targetId] || 'a module';
    const map = {
      'organization.created': `${who} created the organization`,
      'organization.updated': `${who} renamed the organization to “${e.meta?.to ?? ''}”`,
      'role.created': `${who} created the role “${e.meta?.name ?? ''}”`,
      'role.updated': `${who} changed a role`,
      'role.deleted': `${who} deleted the role “${e.meta?.name ?? ''}”`,
      'member.invited': `${who} added ${target}`,
      'member.updated': `${who} changed ${target}`,
      'module.enabled': `${who} switched on ${mod}`,
      'module.disabled': `${who} switched off ${mod}`,
      'record.created': `${who} added a record to ${prettyType(e.targetType)}`,
      'record.updated': `${who} changed a record in ${prettyType(e.targetType)}`,
      'record.deleted': `${who} deleted a record from ${prettyType(e.targetType)}`,
    };
    return map[e.action] || `${who}: ${e.action}`;
  }

  async function viewActivity(main, seq) {
    main.replaceChildren(pageHead('Activity'), ...skeleton());
    const [{ entries }, membersRes, modulesRes] = await Promise.all([
      api('GET', '/audit-logs?limit=100'),
      can('members.read') ? api('GET', '/members?limit=100').catch(() => ({ members: [] })) : { members: [] },
      can('modules.read') ? api('GET', '/modules').catch(() => ({ modules: [] })) : { modules: [] },
    ]);
    if (!alive(seq)) return;
    const names = Object.fromEntries(membersRes.members.map((m) => [m.uid, m.displayName]));
    const moduleNames = Object.fromEntries(modulesRes.modules.map((m) => [m.id, m.name]));
    main.replaceChildren(pageHead('Activity'),
      entries.length
        ? h('ol', { class: 'timeline' }, entries.map((e) => h('li', null, h('div', { class: 't' }, describe(e, names, moduleNames)), h('div', { class: 's' }, timeAgo(e.at)))))
        : h('div', { class: 'empty-state' }, h('strong', null, 'Nothing yet'), 'Changes to members, roles and modules will show up here.'));
  }


  // ---------- export ----------
  async function exportCsv(moduleId, entityId) {
    try {
      const token = await getToken();
      const res = await request(`${API}/records/${moduleId}/${entityId}/export.csv`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error?.message || 'Export failed. Please try again.');
      }
      const url = URL.createObjectURL(await res.blob());
      const a = h('a', { href: url, download: `${moduleId}-${entityId}.csv` });
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      toast('Spreadsheet downloaded');
    } catch (e) { toast(e.message, true); }
  }


  // ---------- import from a spreadsheet (CSV) ----------
  function parseCsv(text) {
    const rows = [];
    let row = [];
    let cell = '';
    let q = false;
    const t = text.replace(/^﻿/, '');
    for (let i = 0; i < t.length; i += 1) {
      const c = t[i];
      if (q) {
        if (c === '"' && t[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
        if (c === '\r' && t[i + 1] === '\n') i += 1;
        row.push(cell); cell = '';
        if (row.some((x) => x.trim() !== '')) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x.trim() !== '')) rows.push(row);
    return rows;
  }

  // Lower-case letters and digits only, so "Full Name", "full_name" and "FULLNAME" all compare equal.
  const norm = (t) => String(t).toLowerCase().replace(/[^a-z0-9]/g, '');
  // Best guess of which field a spreadsheet column is meant for. The person can change every guess.
  function guessField(def, heading, taken) {
    const n = norm(heading);
    if (!n) return null;
    const free = def.fields.filter((f) => !taken.has(f.key));
    return free.find((f) => norm(f.label) === n || norm(f.key) === n)
      || free.find((f) => n.length >= 3 && (norm(f.label).includes(n) || n.includes(norm(f.label)))) || null;
  }

  function importSheet(mod, entityId, def) {
    openSheet(`Import ${def.plural.toLowerCase()}`, (close) => {
      const out = h('div', { class: 'stack' });
      const file = h('input', { class: 'input', type: 'file', accept: '.csv,text/csv', 'aria-label': 'Choose a CSV file' });
      file.addEventListener('change', async () => {
        const f = file.files[0];
        if (!f) return;
        if (f.size > 1000000) { out.replaceChildren(h('div', { class: 'form-error' }, 'That file is too large. Keep it under 1 MB.')); return; }
        const [head, ...body] = parseCsv(await f.text());
        if (!head || !body.length) { out.replaceChildren(h('div', { class: 'form-error' }, 'The file needs a first row with column names and at least one row of data.')); return; }
        const taken = new Set();
        const map = head.map((x) => { const g = guessField(def, x, taken); if (g) taken.add(g.key); return g ? g.key : ''; });
        showMapping(head, body, map);
      });

      // Step 2: check which column goes where, look at a preview, then import.
      function showMapping(head, body, map) {
        const selects = head.map((name, i) => {
          const sel = h('select', { class: 'select', 'aria-label': `Where does "${name}" go?` },
            h('option', { value: '' }, 'Skip this column'),
            def.fields.map((fl) => h('option', { value: fl.key }, fl.label + (fl.required ? ' *' : ''))));
          sel.value = map[i];
          sel.addEventListener('change', () => { map[i] = sel.value; refresh(); });
          return sel;
        });
        const note = h('div', { class: 'stack' });
        const preview = h('ul', { class: 'muted' });
        const go = h('button', { class: 'btn block', type: 'button' }, 'Import');
        const rowObject = (cells) => {
          const o = {};
          map.forEach((key, i) => {
            const fl = def.fields.find((x) => x.key === key);
            const v = (cells[i] ?? '').trim();
            if (!fl || v === '') return;
            o[fl.key] = fl.type === 'number' ? Number(v.replace(/,/g, '')) : v;
          });
          return o;
        };
        function refresh() {
          const used = map.filter(Boolean);
          const dupes = [...new Set(used.filter((k, i) => used.indexOf(k) !== i))].map((k) => def.fields.find((x) => x.key === k).label);
          const missing = def.fields.filter((fl) => fl.required && !used.includes(fl.key)).map((fl) => fl.label);
          note.replaceChildren(
            dupes.length ? h('div', { class: 'form-error' }, `More than one column goes to: ${dupes.join(', ')}. Skip one of them.`) : null,
            missing.length ? h('div', { class: 'form-error' }, `Still needed: ${missing.join(', ')}. Choose a column for each.`) : null,
            !used.length ? h('div', { class: 'form-error' }, 'No column is matched yet.') : null);
          preview.replaceChildren(...body.slice(0, 3).map((cells, n) => h('li', null, `Row ${n + 1}: `, Object.entries(rowObject(cells)).map(([k, v]) => `${def.fields.find((x) => x.key === k).label}: ${v}`).join(' · ') || '(empty)')));
          go.disabled = Boolean(dupes.length || missing.length || !used.length);
          go.textContent = `Import ${body.length} row${body.length === 1 ? '' : 's'}`;
        }
        go.addEventListener('click', async () => {
          const rows = body.map(rowObject);
          go.disabled = true;
          let created = 0; const problems = [];
          const progress = h('p', { class: 'muted' }, 'Starting…');
          out.replaceChildren(progress);
          try {
            for (let i = 0; i < rows.length; i += 100) {
              progress.textContent = `Importing ${Math.min(i + 100, rows.length)} of ${rows.length}…`;
              const r = await api('POST', `/records/${mod.id}/${entityId}/import`, { rows: rows.slice(i, i + 100) });
              created += r.created;
              r.errors.forEach((e) => problems.push(`Row ${i + e.row + 1}: ${e.message}`));
            }
          } catch (e) { problems.push(e.message); }
          out.replaceChildren(
            h('p', null, `${created} added.${problems.length ? ` ${problems.length} skipped:` : ''}`),
            problems.length ? h('ul', { class: 'muted' }, problems.slice(0, 8).map((p) => h('li', null, p)), problems.length > 8 ? h('li', null, `…and ${problems.length - 8} more`) : null) : null,
            h('button', { class: 'btn block', type: 'button', onclick: () => { close(); renderApp(); } }, 'Done'));
        });
        out.replaceChildren(
          h('p', { class: 'muted' }, 'Check where each column of your file should go. Fields marked * are needed.'),
          h('div', { class: 'stack' }, head.map((name, i) => h('label', { class: 'field' }, h('span', null, name || `Column ${i + 1}`), selects[i]))),
          h('p', { class: 'muted' }, 'Preview of the first rows:'), preview, note, go);
        refresh();
      }
      return h('div', { class: 'stack' },
        h('p', { class: 'muted' }, 'Choose a CSV file (save your sheet as CSV from Excel or Google Sheets). The first row should hold the column names. Next you will see where each column goes before anything is added. Linked fields must match an existing record exactly.'),
        file, out);
    });
  }

  // ---------- recycle bin ----------
  function binSheet() {
    openSheet('Recycle bin', (close) => {
      const list = h('ul', { class: 'list' });
      const note = h('p', { class: 'muted' }, 'Loading…');
      const load = async () => {
        try {
          const { items, keepDays } = await api('GET', '/trash');
          note.textContent = items.length ? `Deleted records stay here for ${keepDays} days.` : 'The bin is empty.';
          list.replaceChildren(...items.map((it) => h('li', null, h('div', { class: 'item' },
            h('span', { class: 'grow' }, h('div', { class: 't' }, it.title), h('div', { class: 's' }, `${it.kind} · deleted ${timeAgo(it.deletedAt)}`)),
            h('button', { class: 'btn small', type: 'button', onclick: async () => {
              try { await api('POST', `/trash/${it.id}/restore`, {}); toast('Restored'); load(); } catch (e) { toast(e.message, true); }
            } }, 'Restore'),
            h('button', { class: 'btn small ghost', type: 'button', onclick: async () => {
              if (!window.confirm('Delete this for good? This cannot be undone.')) return;
              try { await api('DELETE', `/trash/${it.id}`); load(); } catch (e) { toast(e.message, true); }
            } }, 'Delete')))));
        } catch (e) { note.textContent = e.message; }
      };
      load();
      return h('div', { class: 'stack' }, note, list, h('button', { class: 'btn quiet block', type: 'button', onclick: close }, 'Close'));
    });
  }

  // ---------- plan and billing ----------
  const naira = (kobo) => (kobo === 0 ? 'Free' : `₦${(kobo / 100).toLocaleString('en-NG')} / month`);
  const cap = (n) => (n === null ? 'Unlimited' : n.toLocaleString('en-NG'));

  async function viewBilling(main, seq) {
    main.replaceChildren(pageHead('Plan and billing'), ...skeleton());
    // After paying, Paystack sends the person back here with ?reference=...
    const ref = new URLSearchParams(location.hash.split('?')[1] || '').get('reference');
    if (ref && can('organization.manage')) {
      history.replaceState(null, '', '#/billing');
      try {
        const r = await api('POST', '/billing/verify', { reference: ref });
        toast(r.paid ? 'Payment received. Your plan is updated.' : 'Payment not completed yet.', !r.paid);
      } catch (e) { toast(e.message, true); }
    }
    const b = await api('GET', '/billing');
    if (!alive(seq)) return;
    const cur = b.current;
    const plan = b.plans.find((p) => p.id === cur.id);
    const until = cur.expiresAt ? new Date(cur.expiresAt).toLocaleDateString('en-NG', { day: 'numeric', month: 'short', year: 'numeric' }) : null;
    const meter = (label, used, limit) => h('li', null, h('div', { class: 'item' }, h('span', { class: 'grow' }, h('div', { class: 't' }, label),
      h('div', { class: 's' }, `${used.toLocaleString('en-NG')} of ${cap(limit)}`))));
    const choose = (p) => async () => {
      try {
        const r = await api('POST', '/billing/checkout', { planId: p.id });
        location.href = r.authorizationUrl;
      } catch (e) { toast(e.message, true); }
    };
    main.replaceChildren(...[
      pageHead('Plan and billing'),
      h('div', { class: 'section' },
        h('h2', null, `${plan.name} plan`),
        h('p', { class: 'muted' }, cur.expired
          ? `Your ${cur.was} period ended, so you are on the Free plan. Your data is safe. Upgrade to add more.`
          : until ? `Active until ${until}.` : 'No expiry date.'),
        !b.enforced ? h('p', { class: 'muted' }, 'Limits are not being enforced yet, so nothing is blocked during testing.') : null),
      h('div', { class: 'section' }, h('h2', null, 'Usage')),
      h('ul', { class: 'list' },
        meter('Members', b.usage.members, plan.members),
        meter('Modules switched on', b.usage.modules, plan.modules),
        meter('Records in your largest type', b.usage.records.largestType, plan.records)),
      h('div', { class: 'section' }, h('h2', null, 'Plans')),
      h('ul', { class: 'list' }, b.plans.filter((p) => p.id !== 'trial').map((p) => {
        const isCurrent = p.id === cur.id;
        const buyable = p.priceKobo > 0 && !isCurrent;
        const tap = () => {
          if (!buyable) return;
          if (!can('organization.manage')) { toast('Only an organization administrator can change the plan.', true); return; }
          if (!b.paymentsEnabled) { toast('Online payment is not switched on on this server yet.', true); return; }
          toast('Opening the payment page…');
          choose(p)();
        };
        return h('li', null, h('button', { class: 'item', type: 'button', onclick: tap },
          h('span', { class: 'grow' },
            h('div', { class: 't' }, `${p.name} · ${naira(p.priceKobo)}`),
            h('div', { class: 's' }, `${cap(p.members)} members · ${cap(p.modules)} modules · ${cap(p.records)} records per type${p.charts ? ' · charts' : ''}${p.exports ? ' · export' : ''}`)),
          isCurrent ? h('span', { class: 'chip' }, 'Current') : buyable ? h('span', { class: 'chip' }, 'Choose') : null));
      })),
      !b.paymentsEnabled ? h('div', { class: 'section' }, h('p', { class: 'muted' }, 'Online payment is not switched on yet. On the server, check that PAYSTACK_SECRET_KEY is set in Render, then redeploy.')) : null,
    ].filter(Boolean));
  }

  // ---------- More ----------
  async function viewMore(main) {
    const { organization } = state.me;
    const row = (title, sub, onclick, trailing) => h('li', null, onclick
      ? h('button', { class: 'item', type: 'button', onclick }, h('span', { class: 'grow' }, h('div', { class: 't' }, title), sub ? h('div', { class: 's' }, sub) : null), trailing || h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'))
      : h('div', { class: 'item' }, h('span', { class: 'grow' }, h('div', { class: 't' }, title), sub ? h('div', { class: 's' }, sub) : null)));
    main.replaceChildren(...[pageHead('More'),
      h('div', { class: 'section' }, h('h2', null, 'Organization')),
      h('ul', { class: 'list' },
        row(organization.name, `${typeLabel(organization.type)}${can('organization.manage') ? ' · tap to rename' : ''}`, can('organization.manage') ? renameSheet : null),
        can('roles.read') ? row('Roles and permissions', 'Control who can do what', () => { location.hash = '#/roles'; }) : null,
        can('records.write') ? row('Recycle bin', 'Restore deleted records', binSheet) : null,
        can('organization.read') ? row('Plan and billing', 'See your plan, usage and upgrade', () => { location.hash = '#/billing'; }) : null),
      state.me.platformRole ? h('div', { class: 'section' }, h('h2', null, 'Datrix staff')) : null,
      state.me.platformRole ? h('ul', { class: 'list' }, row('Platform console', `Signed in as ${state.me.platformRole.replace('_', ' ')}`, renderPlatform)) : null,
      h('div', { class: 'section' }, h('h2', null, 'Account')),
      h('ul', { class: 'list' },
        row(session?.email || state.me.email, 'Signed in'),
        row('Send a password reset email', null, async () => {
          try { await idp('sendOobCode', { requestType: 'PASSWORD_RESET', email: session.email }); toast('Reset link sent to your email'); } catch (e) { toast(e.message, true); }
        }),
        row('Check server connection', null, async () => {
          const t0 = Date.now();
          try { const r = await request(`${API}/health`); toast(r.ok ? `Server is up (${Date.now() - t0} ms)` : 'Server answered with an error', !r.ok); } catch (e) { toast(e.message, true); }
        }),
        row('Privacy policy', null, () => { location.href = '/privacy.html'; }),
        row('Terms of use', null, () => { location.href = '/terms.html'; }),
        row('Sign out', null, () => signOut())),
      h('div', { class: 'section' }, h('p', { class: 'muted' }, 'Datrix 0.3'))].filter(Boolean));
  }

  function renameSheet() {
    openSheet('Rename organization', (close) => {
      const name = h('input', { class: 'input', required: true, maxlength: '100', value: state.me.organization.name });
      const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
      const go = h('button', { class: 'btn block', type: 'submit' }, 'Save name');
      const form = h('form', { novalidate: true }, err, h('label', { class: 'field' }, h('span', null, 'Organization name'), name), h('div', { class: 'stack' }, go));
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (name.value.trim().length < 2) { err.textContent = 'The name needs at least 2 characters.'; err.hidden = false; return; }
        go.disabled = true;
        try { await api('PATCH', '/organization', { name: name.value.trim() }); await loadMe(); close(); toast('Name updated'); renderApp(); }
        catch (ex) { err.textContent = ex.message; err.hidden = false; go.disabled = false; }
      });
      return form;
    });
  }


  // ---------- Platform console (Datrix staff only; the server checks the role on every call) ----------
  async function renderPlatform() {
    const seq = ++navSeq;
    const close = h('button', { class: 'btn small outline', type: 'button', onclick: () => route() }, 'Close');
    const main = h('main', { class: 'page platform' }, pageHeadPlain('Platform', close), ...skeleton());
    setMode('app');
    root.replaceChildren(main);
    try {
      const [ov, { organizations }] = await Promise.all([api('GET', '/platform/overview'), api('GET', '/platform/organizations?limit=100')]);
      if (!alive(seq)) return;
      const t = ov.totals;
      const money = (kobo) => `₦${fmt(Math.round(kobo / 100))}`;
      const kpi = (label, value, sub, tone) => h('div', { class: `card stat${tone ? ` ${tone}` : ''}` }, h('span', { class: 'stat-label' }, label), h('span', { class: 'stat-value' }, value), sub ? h('span', { class: 'stat-sub' }, sub) : null);
      const chart = (title, items, kind, unit) => {
        const data = items.filter((i) => i.count > 0);
        const body = !data.length ? h('p', { class: 'muted' }, 'No data yet.')
          : kind === 'donut' ? h('div', { class: 'donut-wrap' }, donut(data), h('ul', { class: 'legend' }, data.map((it, idx) => h('li', null, h('span', { class: `swatch c${idx % 8}`, 'aria-hidden': 'true' }), h('span', { class: 'bar-label' }, it.label), h('b', null, `${unit || ''}${fmt(it.count)}`)))))
            : bars(items);
        return h('section', { class: 'card chart' }, h('h3', null, title), body);
      };
      const canEdit = ['super_admin', 'support_admin', 'billing_admin'].includes(state.me.platformRole);
      const search = h('input', { class: 'input', type: 'search', placeholder: 'Search organizations', 'aria-label': 'Search organizations' });
      const list = h('ul', { class: 'list' });
      const draw = () => {
        const q = search.value.trim().toLowerCase();
        const shown = organizations.filter((o) => !q || o.name.toLowerCase().includes(q) || typeLabel(o.type).toLowerCase().includes(q));
        list.replaceChildren(...(shown.length ? shown.map((o) => h('li', null, h(canEdit ? 'button' : 'div', { class: `item${o.status === 'active' ? '' : ' off'}`, type: canEdit ? 'button' : null, onclick: canEdit ? () => orgSheetPlatform(o) : null },
          h('span', { class: `avatar ${hue(o.id)}`, 'aria-hidden': 'true' }, initials(o.name)),
          h('span', { class: 'grow' }, h('div', { class: 't' }, o.name), h('div', { class: 's' }, `${typeLabel(o.type)} · ${planLabel(o.plan)}${o.planEnds ? ` until ${new Date(o.planEnds).toLocaleDateString('en-NG', { day: 'numeric', month: 'short' })}` : ''}`)),
          h('span', { class: `chip${o.status === 'active' ? '' : ' muted'}` }, o.status === 'active' ? 'Active' : 'Suspended')))) : [h('li', { class: 'muted pad' }, 'No organizations match.')]));
      };
      search.addEventListener('input', draw);
      draw();
      const actLine = (r) => ({ 'organization.status_changed': `Organization ${r.meta?.to === 'suspended' ? 'suspended' : 'reactivated'}`, 'organization.plan_set': `Plan set to ${planLabel(r.meta?.planId)}` }[r.action] || r.action);
      main.replaceChildren(...[
        pageHeadPlain('Platform', close),
        h('div', { class: 'welcome' }, h('h1', null, 'Control room'), h('p', { class: 'lede' }, `${t.organizations} organization${t.organizations === 1 ? '' : 's'}, ${t.paying} paying. You see names, plans and totals only, never members or records.`)),
        h('div', { class: 'section' }, h('div', { class: 'stats' },
          kpi('Organizations', fmt(t.organizations), `+${t.newThisWeek} this week`),
          kpi('Paying', fmt(t.paying), `${t.onTrial} on trial · ${t.onFree} on Free`),
          kpi('Expected monthly income', money(ov.money.mrrKobo), `Average ${money(ov.money.arpuKobo)} per paying`),
          kpi('Collected so far', money(ov.money.collectedKobo)),
          kpi('Ending within 7 days', fmt(t.expiringSoon), 'Paid plans to follow up', t.expiringSoon ? 'warn' : ''),
          kpi('Unfinished checkouts', fmt(t.unfinishedCheckouts), 'Started paying, not completed', t.unfinishedCheckouts ? 'warn' : ''),
          kpi('Lapsed to Free', fmt(t.lapsed), 'Trial or plan ended'),
          kpi('Suspended', fmt(t.suspended)))),
        h('div', { class: 'section charts' },
          chart('Income by month (₦)', ov.incomeByMonth, 'bars'),
          chart('Organizations by plan', ov.byPlan, 'donut'),
          chart('Sign-ups by month', ov.signupsByMonth, 'bars'),
          chart('Organizations by type', ov.byType.map((i) => ({ ...i, label: typeLabel(i.label) })), 'bars')),
        h('div', { class: 'section' }, h('h2', null, 'Organizations'), search),
        list,
        h('div', { class: 'section' }, h('h2', null, 'Recent platform activity')),
        h('ul', { class: 'list' }, ov.recent.length ? ov.recent.map((r) => h('li', null, h('div', { class: 'item' }, h('span', { class: 'grow' }, h('div', { class: 't' }, actLine(r)), h('div', { class: 's' }, new Date(r.at).toLocaleString('en-NG', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })))))) : [h('li', { class: 'muted pad' }, 'No staff actions yet.')]),
        ov.sampleLimited ? h('div', { class: 'section' }, h('p', { class: 'muted' }, 'Totals cover the first 1,000 organizations.')) : null,
      ].filter(Boolean));
    } catch (e) {
      main.replaceChildren(pageHeadPlain('Platform', close), h('div', { class: 'empty-state' }, e.message));
    }
  }
  const pageHeadPlain = (title, action) => h('div', { class: 'page-head' }, h('div', null, h('h1', null, title)), action || null);
  const planLabel = (id) => ({ free: 'Free', trial: 'Trial', basic: 'Basic', pro: 'Pro', premium: 'Premium' }[id] || id || 'Trial');

  // Staff actions on one organization: set a plan by hand, suspend or reactivate.
  function orgSheetPlatform(o) {
    const role = state.me.platformRole;
    const canPlan = ['super_admin', 'billing_admin'].includes(role);
    const canStatus = ['super_admin', 'support_admin'].includes(role);
    openSheet(o.name, (close) => {
      const plan = h('select', { class: 'input', 'aria-label': 'Plan' }, ['free', 'basic', 'pro', 'premium'].map((id) => h('option', { value: id, selected: id === o.plan ? true : null }, planLabel(id))));
      const days = h('input', { class: 'input', type: 'number', min: '1', max: '3650', value: '30', inputmode: 'numeric', 'aria-label': 'Days' });
      const save = h('button', { class: 'btn block', type: 'button' }, 'Set plan');
      save.addEventListener('click', async () => {
        save.disabled = true;
        try { await api('PUT', `/platform/organizations/${encodeURIComponent(o.id)}/plan`, plan.value === 'free' ? { planId: 'free' } : { planId: plan.value, days: Number(days.value) || 30 }); close(); toast('Plan updated'); renderPlatform(); }
        catch (e) { toast(e.message, true); save.disabled = false; }
      });
      const suspend = o.status === 'active';
      return h('div', { class: 'stack' },
        h('p', { class: 'muted' }, `${typeLabel(o.type)} · ${planLabel(o.plan)}${o.planEnds ? ` until ${new Date(o.planEnds).toLocaleDateString('en-NG')}` : ''} · ${o.status}`),
        canPlan ? h('div', { class: 'stack' }, h('label', { class: 'field' }, h('span', null, 'Plan'), plan), h('label', { class: 'field' }, h('span', null, 'Days (ignored for Free)'), days), save) : null,
        canStatus ? h('button', { class: `btn ${suspend ? 'danger ' : 'outline '}block`, type: 'button', onclick: () => { close(); orgStatusSheet(o); } }, suspend ? 'Suspend organization' : 'Reactivate organization') : null,
        h('button', { class: 'btn quiet block', type: 'button', onclick: close }, 'Close'));
    });
  }

  function orgStatusSheet(o) {
    const suspend = o.status === 'active';
    confirmSheet({
      title: suspend ? `Suspend ${o.name}?` : `Reactivate ${o.name}?`,
      message: suspend ? 'Everyone in this organization will be locked out until you reactivate it.' : 'Everyone in this organization will be able to sign in again.',
      action: suspend ? 'Suspend' : 'Reactivate', danger: suspend,
      onConfirm: async () => { await api('PATCH', `/platform/organizations/${encodeURIComponent(o.id)}`, { status: suspend ? 'suspended' : 'active' }); toast(suspend ? 'Organization suspended' : 'Organization reactivated'); renderPlatform(); },
    });
  }

  // ---------- Roles ----------
  async function viewRoles(main, seq) {
    main.replaceChildren(pageHead('Roles'), ...skeleton());
    const { roles } = await api('GET', '/roles');
    if (!alive(seq)) return;
    const add = can('roles.manage') ? h('button', { class: 'btn small', type: 'button', onclick: () => roleSheet(null) }, 'New role') : null;
    main.replaceChildren(pageHead('Roles', add),
      h('div', { class: 'section' }, h('a', { class: 'btn quiet', href: '#/more' }, '‹ Back')),
      h('ul', { class: 'list' }, roles.map((r) => h('li', null,
        h('button', { class: 'item', type: 'button', onclick: () => roleSheet(r) },
          h('span', { class: 'grow' }, h('div', { class: 't' }, r.name), h('div', { class: 's' }, `${r.permissions.length} permission${r.permissions.length === 1 ? '' : 's'}`)),
          r.builtIn ? h('span', { class: 'chip muted' }, 'Built in') : h('span', { class: 'chev', 'aria-hidden': 'true' }, '›'))))));
  }

  function roleSheet(role) {
    const editable = can('roles.manage') && !(role && role.builtIn);
    openSheet(role ? role.name : 'New role', (close) => {
      const name = h('input', { class: 'input', required: true, maxlength: '50', value: role?.name || '', disabled: editable ? null : true });
      const err = h('div', { class: 'form-error', role: 'alert', hidden: true });
      const boxes = PERMS.map(([id, label]) => {
        const mine = state.me.permissions.includes(id);
        const box = h('input', { type: 'checkbox', id: `p-${id}`, checked: role?.permissions.includes(id) ? true : null, disabled: editable && mine ? null : true });
        return { id, box, row: h('label', { class: `perm${editable && !mine ? ' locked' : ''}`, for: `p-${id}` }, box,
          h('span', null, h('div', { class: 't' }, label), editable && !mine ? h('div', { class: 's' }, 'You do not hold this permission yourself') : null)) };
      });
      const save = h('button', { class: 'btn block', type: 'button' }, role ? 'Save changes' : 'Create role');
      save.addEventListener('click', async () => {
        err.hidden = true;
        const permissions = boxes.filter((b) => b.box.checked).map((b) => b.id);
        if (name.value.trim().length < 2) { err.textContent = 'The role name needs at least 2 characters.'; err.hidden = false; return; }
        save.disabled = true;
        try {
          if (role) await api('PATCH', `/roles/${role.id}`, { name: name.value.trim(), permissions });
          else await api('POST', '/roles', { name: name.value.trim(), permissions });
          close(); toast('Role saved'); renderApp();
        } catch (ex) { err.textContent = ex.message; err.hidden = false; save.disabled = false; }
      });
      const remove = role && editable ? h('button', { class: 'btn danger block', type: 'button', onclick: () => {
        close();
        confirmSheet({ title: `Delete ${role.name}?`, message: 'Members using this role must be moved to another role first.', action: 'Delete role', danger: true,
          onConfirm: async () => { await api('DELETE', `/roles/${role.id}`); toast('Role deleted'); renderApp(); } });
      } }, 'Delete role') : null;
      return h('div', null, err,
        h('label', { class: 'field' }, h('span', null, 'Role name'), name),
        h('div', { class: 'field' }, h('span', null, 'What this role can do'), boxes.map((b) => b.row)),
        editable ? h('div', { class: 'stack' }, save, remove) : h('p', { class: 'muted' }, role?.builtIn ? 'Built-in roles cannot be changed.' : 'You do not have permission to change roles.'));
    });
  }

  const VIEWS = { reports: viewReports, records: viewRecords, home: viewHome, members: viewMembers, modules: viewModules, activity: viewActivity, more: viewMore, roles: viewRoles, billing: viewBilling };

  // ---------- routing and start ----------
  function route() {
    const s = state.me?.state;
    if (!session) return renderAuth('signin');
    if (s === 'none') return renderCreateOrg();
    if (s === 'org_suspended' || s === 'member_inactive') return renderBlocked(s);
    return renderApp();
  }

  async function start() {
    try {
      setMode('auth');
      root.replaceChildren(...skeleton());
      await loadMe();
      route();
    } catch (err) {
      if (!session) return;
      root.replaceChildren(h('div', { class: 'auth-sheet' }, h('h1', null, 'Could not start'), h('p', { class: 'lede' }, err.message),
        h('div', { class: 'stack' }, h('button', { class: 'btn block', type: 'button', onclick: start }, 'Try again'), h('button', { class: 'btn quiet', type: 'button', onclick: () => signOut() }, 'Sign out'))));
    }
  }

  window.addEventListener('hashchange', () => { if (session && state.me?.state === 'ok') renderApp(); });

  if (session && CFG.apiKey) start(); else renderAuth('signin');
})();
