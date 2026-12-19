// Moves Datrix data from the old document store (Firestore) into PostgreSQL.
//   readSource  : reads everything into memory (read-only; the old store is never changed)
//   transform   : pure function, turns old documents into table rows and lists every problem it meets
//   load        : writes rows inside ONE database transaction
//   reconcile   : counts and adds up both sides and compares
//   run         : readSource -> transform -> load -> reconcile; commits ONLY when asked AND everything matches
// A "dry run" does the whole job and then rolls it back, so nothing is kept. Nothing is ever guessed:
// anything that cannot be converted exactly is listed as an issue and the original text is kept in import_notes.

const { randomUUID } = require('node:crypto');
const { MODULE_ENTITIES, LIMITS } = require('../moduleSchemas');
const { PERMISSIONS, BUILT_IN_ROLES, MODULES, ORGANIZATION_TYPES } = require('../permissions');
const { PLANS, effectivePlan, TRIAL_DAYS } = require('../plans');
const { columnFor, tableFor } = require('../db/columns');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86400000;
const BIG = 100000;
const isUuid = (s) => typeof s === 'string' && UUID_RE.test(s);
const goodDate = (s) => typeof s === 'string' && !Number.isNaN(Date.parse(s));
const iso = (s, fallback) => (goodDate(s) ? new Date(s).toISOString() : fallback);

// ---------------------------------------------------------------- reading
async function readSource(store) {
  const orgDocs = await store.list('organizations', { limit: BIG });
  const orgs = [];
  for (const o of orgDocs) {
    const { id, ...doc } = o;
    const base = `organizations/${id}`;
    const entry = {
      id, doc,
      roles: await store.list(`${base}/roles`, { limit: BIG }),
      members: await store.list(`${base}/members`, { limit: BIG }),
      audit: await store.list(`${base}/auditLogs`, { limit: BIG }),
      trash: await store.list(`${base}/trash`, { limit: BIG }),
      records: {},
    };
    for (const [mod, ents] of Object.entries(MODULE_ENTITIES)) {
      for (const ent of Object.keys(ents)) {
        entry.records[`${mod}/${ent}`] = await store.list(`${base}/rec_${mod}_${ent}`, { limit: BIG });
      }
    }
    orgs.push(entry);
  }
  const userIndex = {};
  for (const u of await store.list('userIndex', { limit: BIG })) userIndex[u.id] = u.orgId;
  return {
    orgs,
    userIndex,
    admins: await store.list('platformAdmins', { limit: BIG }),
    intents: await store.list('paymentIntents', { limit: BIG }),
    platformAudit: await store.list('platformAuditLogs', { limit: BIG }),
  };
}

// ---------------------------------------------------------------- value conversion
const MAX_LEN = { text: 200, phone: 40, email: 200, select: 60 };

// Returns { value, note } ; note is set when the stored value could not be kept exactly.
function convert(field, raw) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  switch (field.type) {
    case 'number': {
      const n = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(n) || Math.abs(n) >= 1e12) return { value: null, note: raw };
      const r = Math.round(n * 100) / 100;
      return { value: r, note: Math.abs(r - n) > 1e-9 ? raw : undefined };
    }
    case 'date': {
      const s = String(raw);
      const ok = /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
      return ok ? { value: s } : { value: null, note: raw };
    }
    case 'select': return field.options.includes(raw) ? { value: raw } : { value: null, note: raw };
    case 'longtext': return { value: String(raw) };
    default: {
      const s = String(raw);
      const max = MAX_LEN[field.type] || MAX_LEN.text;
      return s.length > max ? { value: s.slice(0, max), note: s } : { value: s };
    }
  }
}

// ---------------------------------------------------------------- transform
// ref = ids of reference data already in the database: { roles:{key:id}, permissions:{key:id}, modules:{key:id}, plans:{key:id} }
function transform(src, ref, { now = Date.now() } = {}) {
  const T = {}; // table -> rows
  const add = (table, row) => { (T[table] = T[table] || []).push(row); };
  const issues = [];
  const issue = (kind, where, detail) => issues.push({ kind, where, detail });
  const map = []; // [kind, sourceId, targetId]

  // ----- users
  const userId = {}; // uid -> uuid
  const userRow = (uid, email, displayName, createdAt) => {
    if (userId[uid]) return;
    const id = randomUUID();
    userId[uid] = id;
    map.push(['user', uid, id]);
    add('users', { id, auth_subject: uid, email: email || `${uid}@unknown.invalid`, display_name: displayName || null, created_at: createdAt });
    if (!email) issue('user_email_unknown', `user ${uid}`, 'No email stored; a placeholder was used. It must be corrected on first sign-in.');
  };
  const seenUid = new Set();
  for (const o of src.orgs) for (const m of o.members) {
    if (seenUid.has(m.id)) continue; seenUid.add(m.id);
    userRow(m.id, m.email, m.displayName, iso(m.createdAt, new Date(now).toISOString()));
  }
  for (const a of src.admins) userRow(a.id, null, null, new Date(now).toISOString());

  // ----- organizations and everything inside them
  const orgIds = {}; // old id -> uuid
  const memberOrg = {}; // uid -> old org id already holding a membership
  for (const o of src.orgs) {
    const d = o.doc;
    const orgId = isUuid(o.id) ? o.id.toLowerCase() : randomUUID();
    orgIds[o.id] = orgId;
    map.push(['organization', o.id, orgId]);
    const createdAt = iso(d.createdAt, new Date(now).toISOString());
    let type = d.type;
    if (!ORGANIZATION_TYPES.includes(type)) { issue('org_type_unknown', `org ${o.id}`, `Type "${type}" stored as "other".`); type = 'other'; }
    let status = d.status;
    if (!['active', 'suspended'].includes(status)) { issue('org_status_unknown', `org ${o.id}`, `Status "${status}" stored as "active".`); status = 'active'; }
    add('organizations', { id: orgId, name: String(d.name || '(unnamed)').slice(0, 180), organization_type: type, status, created_at: createdAt });
    add('organization_settings', { organization_id: orgId });

    // modules
    for (const m of d.modules || []) {
      if (!ref.modules[m]) { issue('module_unknown', `org ${o.id}`, `Module "${m}" is not in the catalog; skipped.`); continue; }
      add('organization_modules', { organization_id: orgId, module_id: ref.modules[m], status: 'active', activated_at: createdAt });
    }

    // plan -> subscription
    const stored = d.plan;
    let planKey = stored?.id; let sStatus; let periodEnd = null; let trialEnd = null;
    if (stored && !PLANS[planKey]) { issue('plan_unknown', `org ${o.id}`, `Plan "${planKey}" stored as free.`); planKey = 'free'; }
    if (!stored) {
      planKey = 'trial'; trialEnd = new Date(Date.parse(createdAt) + TRIAL_DAYS * DAY).toISOString();
      sStatus = Date.parse(trialEnd) > now ? 'trial' : 'expired';
    } else if (planKey === 'free') sStatus = 'active';
    else {
      periodEnd = goodDate(stored.expiresAt) ? new Date(stored.expiresAt).toISOString() : null;
      if (planKey === 'trial') { trialEnd = periodEnd; periodEnd = null; sStatus = trialEnd && Date.parse(trialEnd) > now ? 'trial' : 'expired'; }
      else sStatus = periodEnd && Date.parse(periodEnd) > now ? 'active' : 'expired';
    }
    // Same answer the live app gives, so nobody's access changes at cut-over.
    const eff = effectivePlan(d, now).id;
    const subId = randomUUID();
    add('subscriptions', {
      id: subId, organization_id: orgId, plan_id: ref.plans[planKey], status: sStatus, started_at: createdAt,
      current_period_end: periodEnd, trial_end: trialEnd, created_at: createdAt,
    });
    (T._effective = T._effective || []).push({ orgId, expected: eff });
    (T._subId = T._subId || {})[orgId] = subId;

    // roles
    const roleId = {}; // old role id -> uuid
    for (const r of o.roles) {
      if (r.builtIn && BUILT_IN_ROLES[r.id]) {
        roleId[r.id] = ref.roles[r.id];
        const a = [...(r.permissions || [])].sort().join(); const b = [...BUILT_IN_ROLES[r.id].permissions].sort().join();
        if (a !== b) issue('builtin_role_differs', `org ${o.id} role ${r.id}`, 'Stored permissions differ from the standard role; the standard role is used.');
        continue;
      }
      const id = isUuid(r.id) ? r.id.toLowerCase() : randomUUID();
      roleId[r.id] = id; map.push(['role', `${o.id}/${r.id}`, id]);
      const key = `custom_${String(r.id).replace(/[^a-z0-9_-]/gi, '_').slice(0, 60)}`;
      add('roles', { id, organization_id: orgId, role_key: key, name: String(r.name || key).slice(0, 100), is_system: false, created_at: createdAt });
      for (const p of r.permissions || []) {
        if (!ref.permissions[p]) { issue('permission_unknown', `org ${o.id} role ${r.id}`, `"${p}" skipped.`); continue; }
        add('role_permissions', { role_id: id, permission_id: ref.permissions[p] });
      }
    }

    // members
    for (const m of o.members) {
      const idx = src.userIndex[m.id];
      if (idx && idx !== o.id) issue('user_index_mismatch', `user ${m.id}`, `userIndex points to ${idx} but the member record is in ${o.id}.`);
      if (memberOrg[m.id]) { issue('member_in_two_orgs', `user ${m.id}`, `Already a member of ${memberOrg[m.id]}; the membership in ${o.id} was skipped.`); continue; }
      memberOrg[m.id] = o.id;
      let rid = roleId[m.roleId] || ref.roles[m.roleId];
      if (!rid) { issue('member_role_missing', `user ${m.id}`, `Role "${m.roleId}" not found; set to viewer.`); rid = ref.roles.viewer; }
      let ms = m.status === 'inactive' ? 'suspended' : m.status;
      if (!['active', 'suspended'].includes(ms)) { issue('member_status_unknown', `user ${m.id}`, `Status "${m.status}" stored as active.`); ms = 'active'; }
      add('organization_memberships', { organization_id: orgId, user_id: userId[m.id], role_id: rid, status: ms, joined_at: iso(m.createdAt, createdAt), created_at: iso(m.createdAt, createdAt) });
    }

    // records (live, then recycle bin)
    const idMap = {}; // `${table}|${oldId}` -> uuid
    const titleIndex = {}; // table -> Map(lowercased title -> [uuid])
    const rows = []; // {table, def, mod, ent, doc, deletedAt}
    const take = (mod, ent, oldId, doc, deletedAt) => {
      const table = tableFor(mod, ent);
      const key = `${table}|${oldId}`;
      if (idMap[key]) { issue('record_duplicate_id', `org ${o.id} ${table} ${oldId}`, 'A record with this id already exists; the recycle-bin copy was skipped.'); return; }
      const id = isUuid(oldId) ? oldId.toLowerCase() : randomUUID();
      idMap[key] = id; map.push([`record:${table}`, `${o.id}/${oldId}`, id]);
      rows.push({ table, def: MODULE_ENTITIES[mod][ent], mod, ent, id, oldId, doc, deletedAt });
      const t = String(doc[MODULE_ENTITIES[mod][ent].title] ?? '').trim().toLowerCase();
      if (t) { (titleIndex[table] = titleIndex[table] || new Map()); (titleIndex[table].get(t) ? titleIndex[table].get(t).push(id) : titleIndex[table].set(t, [id])); }
    };
    for (const [k, docs] of Object.entries(o.records)) {
      const [mod, ent] = k.split('/');
      for (const { id: oldId, ...doc } of docs) take(mod, ent, oldId, doc, null);
    }
    for (const t of o.trash) {
      const def = MODULE_ENTITIES[t.moduleId]?.[t.entity];
      if (!def) { issue('trash_unknown_type', `org ${o.id} trash ${t.id}`, `${t.moduleId}/${t.entity} is not a known record type; skipped.`); continue; }
      take(t.moduleId, t.entity, t.id, t.data || {}, iso(t.deletedAt, new Date(now).toISOString()));
    }
    for (const r of rows) {
      const row = { id: r.id, organization_id: orgId };
      const notes = {};
      for (const f of r.def.fields) {
        const col = columnFor(f);
        const raw = r.doc[f.key];
        if (f.type === 'ref') {
          const wanted = raw === undefined || raw === null ? '' : String(raw).trim();
          if (!wanted) { row[col] = null; continue; }
          const targetTable = tableFor(r.mod, f.ref);
          const hits = titleIndex[targetTable]?.get(wanted.toLowerCase()) || [];
          if (hits.length === 1) row[col] = hits[0];
          else {
            row[col] = null; notes[f.key] = raw;
            issue(hits.length ? 'link_ambiguous' : 'link_unresolved', `org ${o.id} ${r.table} ${r.oldId}`, `${f.label}: "${wanted}" ${hits.length ? `matches ${hits.length} records` : 'matches no record'}; original text kept in import_notes.`);
          }
          continue;
        }
        const c = convert(f, raw);
        let v = c.value;
        if (c.note !== undefined) { notes[f.key] = c.note; issue('value_changed', `org ${o.id} ${r.table} ${r.oldId}`, `${f.label}: could not be kept exactly; original kept in import_notes.`); }
        if (v === null && f.required) { v = '(missing)'; notes[f.key] = notes[f.key] ?? null; issue('required_missing', `org ${o.id} ${r.table} ${r.oldId}`, `${f.label} was empty; "(missing)" stored.`); }
        row[col] = v;
      }
      row.import_notes = Object.keys(notes).length ? JSON.stringify(notes) : null;
      row.created_by = userId[r.doc.createdBy] || null;
      row.created_at = iso(r.doc.createdAt, createdAt);
      row.updated_at = iso(r.doc.updatedAt, row.created_at);
      row.deleted_at = r.deletedAt;
      add(r.table, row);
    }

    // audit
    for (const a of o.audit) {
      const meta = { ...(a.meta || {}) };
      const tid = a.targetId;
      if (tid && !isUuid(tid)) meta.targetId = tid;
      add('audit_logs', {
        id: isUuid(a.id) ? a.id.toLowerCase() : randomUUID(), organization_id: orgId, actor_user_id: userId[a.actorUid] || null,
        action: String(a.action || 'unknown').slice(0, 100), entity_type: a.targetType ? String(a.targetType).slice(0, 100) : null,
        entity_id: isUuid(tid) ? tid.toLowerCase() : null, metadata: JSON.stringify(meta), created_at: iso(a.at, createdAt),
      });
    }
  }

  for (const a of src.admins) {
    if (!['super_admin', 'support_admin', 'billing_admin'].includes(a.role)) { issue('platform_role_unknown', `admin ${a.id}`, `Role "${a.role}" skipped.`); continue; }
    add('platform_admins', { user_id: userId[a.id], role: a.role });
  }
  for (const p of src.platformAudit) {
    add('audit_logs', {
      id: isUuid(p.id) ? p.id.toLowerCase() : randomUUID(), organization_id: null, actor_user_id: userId[p.actorUid] || null,
      action: String(p.action || 'unknown').slice(0, 100), entity_type: null, entity_id: isUuid(p.targetId) ? p.targetId.toLowerCase() : null,
      metadata: JSON.stringify({ ...(p.meta || {}), ...(p.targetId && !isUuid(p.targetId) ? { targetId: p.targetId } : {}) }), created_at: iso(p.at, new Date(now).toISOString()),
    });
  }
  for (const p of src.intents) {
    const orgId = orgIds[p.orgId];
    if (!orgId || !ref.plans[p.planId]) { issue('payment_orphan', `payment ${p.id}`, 'Its organization or plan is unknown; skipped.'); continue; }
    add('payment_transactions', {
      organization_id: orgId, plan_id: ref.plans[p.planId], provider_reference: p.id, amount_minor: Number(p.amountKobo) || 0,
      status: p.status === 'paid' ? 'success' : p.status === 'pending' ? 'pending' : 'failed',
      initiated_by: userId[p.uid] || null, verified_at: p.status === 'paid' ? iso(p.paidAt, null) : null, created_at: iso(p.createdAt, new Date(now).toISOString()),
    });
  }
  const effective = T._effective || []; const subIds = T._subId || {};
  delete T._effective; delete T._subId;
  return { tables: T, issues, map, effective, subIds };
}

// ---------------------------------------------------------------- loading
const jsonCols = new Set(['metadata', 'import_notes', 'settings', 'notification_preferences']);

async function insertRows(client, table, rows) {
  if (!rows.length) return;
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const per = Math.max(1, Math.floor(60000 / cols.length));
  for (let i = 0; i < rows.length; i += per) {
    const chunk = rows.slice(i, i + per);
    const params = []; const tuples = chunk.map((r) => `(${cols.map((c) => { params.push(r[c] === undefined ? null : r[c]); return `$${params.length}${jsonCols.has(c) ? '::jsonb' : ''}`; }).join(',')})`);
    await client.query(`INSERT INTO ${table} (${cols.join(',')}) VALUES ${tuples.join(',')}`, params);
  }
}

// Permissions, standard roles, module catalog and plans. Safe to run again.
async function seedReference(client) {
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await client.query("INSERT INTO permissions (permission_key, description) VALUES ($1,$2) ON CONFLICT (permission_key) DO NOTHING", [key, description]);
  }
  for (const [key, role] of Object.entries(BUILT_IN_ROLES)) {
    await client.query("INSERT INTO roles (role_key, name, is_system) SELECT $1::varchar,$2::varchar,true WHERE NOT EXISTS (SELECT 1 FROM roles WHERE role_key=$1::varchar AND organization_id IS NULL)", [key, role.name]);
    await client.query(`INSERT INTO role_permissions (role_id, permission_id)
      SELECT r.id, p.id FROM roles r JOIN permissions p ON p.permission_key = ANY($2) WHERE r.role_key=$1::varchar AND r.organization_id IS NULL ON CONFLICT DO NOTHING`, [key, role.permissions]);
  }
  for (const [key, m] of Object.entries(MODULES)) {
    await client.query("INSERT INTO module_catalog (module_key, name, description) VALUES ($1,$2,$3) ON CONFLICT (module_key) DO NOTHING", [key, m.name, m.description]);
  }
  for (const [key, p] of Object.entries(PLANS)) {
    const interval = key === 'free' ? 'none' : key === 'trial' ? 'trial' : 'month';
    const r = await client.query("INSERT INTO plans (plan_key, name, price_minor, billing_interval) VALUES ($1,$2,$3,$4) ON CONFLICT (plan_key) DO NOTHING RETURNING id", [key, p.name, p.priceKobo, interval]);
    if (r.rowCount) {
      const ent = { members: p.members, modules: p.modules, records: p.records };
      for (const [k, v] of Object.entries(ent)) await client.query('INSERT INTO plan_entitlements (plan_id, entitlement_key, limit_value) VALUES ($1,$2,$3)', [r.rows[0].id, k, v]);
      for (const k of ['charts', 'exports']) await client.query('INSERT INTO plan_entitlements (plan_id, entitlement_key, enabled) VALUES ($1,$2,$3)', [r.rows[0].id, k, p[k]]);
    }
  }
  const pick = async (sql) => Object.fromEntries((await client.query(sql)).rows.map((r) => [r.k, r.id]));
  return {
    roles: await pick('SELECT role_key k, id FROM roles WHERE organization_id IS NULL'),
    permissions: await pick('SELECT permission_key k, id FROM permissions'),
    modules: await pick('SELECT module_key k, id FROM module_catalog'),
    plans: await pick('SELECT plan_key k, id FROM plans'),
  };
}

const ORDER_CORE = ['users', 'organizations', 'organization_settings', 'organization_modules', 'subscriptions', 'roles', 'role_permissions', 'organization_memberships', 'platform_admins', 'payment_transactions'];

async function load(client, plan) {
  const t = plan.tables;
  for (const name of ORDER_CORE) await insertRows(client, name, t[name] || []);
  // Records in two passes: every row first with links empty, then the links (parents may come after children).
  const recordTables = Object.entries(MODULE_ENTITIES).flatMap(([m, es]) => Object.keys(es).map((e) => ({ table: tableFor(m, e), def: es[e] })));
  const linkSets = [];
  for (const { table, def } of recordTables) {
    const linkCols = def.fields.filter((f) => f.type === 'ref').map(columnFor);
    const rows = (t[table] || []).map((r) => { const copy = { ...r }; for (const c of linkCols) { if (copy[c]) linkSets.push([table, copy.id, c, copy[c]]); delete copy[c]; } return copy; });
    await insertRows(client, table, rows);
  }
  for (const [table, id, col, target] of linkSets) await client.query(`UPDATE ${table} SET ${col} = $1 WHERE id = $2`, [target, id]);
  await insertRows(client, 'audit_logs', t.audit_logs || []);
  await insertRows(client, 'migration_map', plan.map.map(([k, s, id]) => ({ source_kind: k, source_id: s, target_id: id })));
}

// ---------------------------------------------------------------- checking
async function reconcile(client, src, plan) {
  const counts = []; const sums = []; const problems = [];
  const cmp = async (label, expected, sql) => {
    const actual = Number((await client.query(sql)).rows[0].n);
    counts.push({ label, expected, actual, ok: expected === actual });
  };
  await cmp('organizations', src.orgs.length, 'SELECT count(*) n FROM organizations');
  await cmp('users', plan.tables.users?.length || 0, 'SELECT count(*) n FROM users');
  const members = new Set(); src.orgs.forEach((o) => o.members.forEach((m) => members.add(m.id)));
  await cmp('memberships', members.size, 'SELECT count(*) n FROM organization_memberships');
  await cmp('custom roles', src.orgs.reduce((n, o) => n + o.roles.filter((r) => !(r.builtIn && BUILT_IN_ROLES[r.id])).length, 0), 'SELECT count(*) n FROM roles WHERE organization_id IS NOT NULL');
  await cmp('audit logs', src.orgs.reduce((n, o) => n + o.audit.length, 0) + src.platformAudit.length, 'SELECT count(*) n FROM audit_logs');
  await cmp('payments', src.intents.length, 'SELECT count(*) n FROM payment_transactions');
  await cmp('platform admins', src.admins.length, 'SELECT count(*) n FROM platform_admins');
  await cmp('organization modules', src.orgs.reduce((n, o) => n + (o.doc.modules || []).length, 0), 'SELECT count(*) n FROM organization_modules');
  await cmp('subscriptions', src.orgs.length, 'SELECT count(*) n FROM subscriptions');

  // records: live + recycle bin, per table; and the totals of every money/number column
  const per = {};
  for (const o of src.orgs) {
    for (const [k, docs] of Object.entries(o.records)) { const [m, e] = k.split('/'); const t = tableFor(m, e); (per[t] = per[t] || { n: 0, sums: {} }).n += docs.length; for (const d of docs) addSums(per[t], m, e, d); }
    for (const tr of o.trash) { const def = MODULE_ENTITIES[tr.moduleId]?.[tr.entity]; if (!def) continue; const t = tableFor(tr.moduleId, tr.entity); (per[t] = per[t] || { n: 0, sums: {} }).n += 1; addSums(per[t], tr.moduleId, tr.entity, tr.data || {}); }
  }
  for (const [mod, es] of Object.entries(MODULE_ENTITIES)) for (const ent of Object.keys(es)) {
    const table = tableFor(mod, ent); const exp = per[table] || { n: 0, sums: {} };
    await cmp(`records: ${table}`, exp.n, `SELECT count(*) n FROM ${table}`);
    for (const f of es[ent].fields.filter((x) => x.type === 'number')) {
      const col = columnFor(f); const actual = Number((await client.query(`SELECT coalesce(sum(${col}),0) n FROM ${table}`)).rows[0].n);
      const expected = Math.round((exp.sums[f.key] || 0) * 100) / 100;
      sums.push({ label: `${table}.${col}`, expected, actual, ok: Math.abs(expected - actual) < 0.005 });
    }
  }
  // each organization must have exactly the plan the live app would give it
  for (const e of plan.effective) {
    const r = await client.query(`SELECT p.plan_key, s.status FROM subscriptions s JOIN plans p ON p.id=s.plan_id WHERE s.organization_id=$1`, [e.orgId]);
    const row = r.rows[0]; const eff = row.status === 'active' || row.status === 'trial' ? row.plan_key : 'free';
    if (eff !== e.expected) problems.push(`Organization ${e.orgId}: plan would be "${eff}" but the live app gives "${e.expected}".`);
  }
  const ok = counts.every((c) => c.ok) && sums.every((s) => s.ok) && problems.length === 0;
  return { ok, counts, sums, problems };
}

function addSums(bucket, mod, ent, doc) {
  for (const f of MODULE_ENTITIES[mod][ent].fields) {
    if (f.type !== 'number') continue;
    const c = convert(f, doc[f.key]);
    if (typeof c.value === 'number') bucket.sums[f.key] = (bucket.sums[f.key] || 0) + c.value;
  }
}

// ---------------------------------------------------------------- the whole job
// client: a connected `pg` Client (as a role that may write; RLS is lifted for this one transaction).
async function run({ store, client, commit = false, now = Date.now() }) {
  const started = Date.now();
  const src = await readSource(store);
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.platform','on',true)");
    const existing = Number((await client.query('SELECT count(*) n FROM organizations')).rows[0].n);
    if (existing) throw new Error(`The new database already holds ${existing} organization(s). Migration only runs into an empty database.`);
    const ref = await seedReference(client);
    const plan = transform(src, ref, { now });
    await load(client, plan);
    const check = await reconcile(client, src, plan);
    const summary = {};
    for (const i of plan.issues) summary[i.kind] = (summary[i.kind] || 0) + 1;
    const willCommit = commit && check.ok;
    await client.query(willCommit ? 'COMMIT' : 'ROLLBACK');
    return {
      mode: commit ? 'commit' : 'dry-run', committed: willCommit, ok: check.ok,
      organizations: src.orgs.length, counts: check.counts, sums: check.sums, problems: check.problems,
      issueSummary: summary, issues: plan.issues, seconds: (Date.now() - started) / 1000,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

function formatReport(r) {
  const L = [];
  L.push(`DATRIX MIGRATION REPORT (${r.mode})`);
  L.push(r.committed ? 'RESULT: data saved to the new database.' : r.ok ? 'RESULT: everything matched. NOTHING was saved (dry run).' : 'RESULT: MISMATCH FOUND. Nothing was saved.');
  L.push(`Organizations: ${r.organizations}   Time: ${r.seconds}s`, '', 'Counts (old store vs new database):');
  for (const c of r.counts) if (c.expected || c.actual || !c.ok) L.push(`  ${c.ok ? 'OK ' : 'BAD'} ${c.label}: ${c.expected} -> ${c.actual}`);
  const money = r.sums.filter((s) => s.expected || s.actual || !s.ok);
  if (money.length) { L.push('', 'Totals of number columns:'); for (const s of money) L.push(`  ${s.ok ? 'OK ' : 'BAD'} ${s.label}: ${s.expected} -> ${s.actual}`); }
  if (r.problems.length) { L.push('', 'Problems:'); r.problems.forEach((p) => L.push(`  ${p}`)); }
  const kinds = Object.entries(r.issueSummary);
  L.push('', kinds.length ? 'Things that need a human look (nothing was guessed):' : 'No data issues found.');
  for (const [k, n] of kinds) L.push(`  ${n} x ${k}`);
  for (const i of r.issues.slice(0, 25)) L.push(`    - ${i.where}: ${i.detail}`);
  if (r.issues.length > 25) L.push(`    ... and ${r.issues.length - 25} more`);
  return L.join('\n');
}

module.exports = { readSource, transform, load, reconcile, run, formatReport, seedReference, convert };
