// PostgreSQL implementation of the same Store interface the app already uses with Firestore and the
// in-memory test store. The routes keep talking in "documents and paths"; this file translates those
// into the relational tables in migrations/. Same behaviour, different storage.
//
//   organizations/{org}                       -> organizations (+ organization_settings, organization_modules, subscriptions)
//   organizations/{org}/roles/{id}            -> roles / role_permissions   (the 4 built-in roles are shared system roles)
//   organizations/{org}/members/{uid}         -> organization_memberships + users
//   organizations/{org}/auditLogs/{id}        -> audit_logs
//   organizations/{org}/rec_{module}_{type}   -> one table per record type (links stored as ids, shown as names)
//   organizations/{org}/trash/{id}            -> the same record tables, rows with deleted_at set
//   userIndex/{uid}, platformAdmins/{uid}, paymentIntents/{ref}, platformAuditLogs/{id}
//
// Every query runs inside the organization's row-level-security context, so even a bug here
// cannot read or write another organization's rows.

const { MODULE_ENTITIES } = require('../moduleSchemas');
const { BUILT_IN_ROLES } = require('../permissions');
const { columnFor, tableFor } = require('../db/columns');
const { seedReference } = require('../migrate/firestoreToPostgres');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (s) => typeof s === 'string' && UUID_RE.test(s);
const ISO = (col) => `to_char(${col} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
const toIso = (v) => (v ? new Date(v).toISOString() : null);

// ---- record-type registry
const RECS = {}; // 'rec_mod_ent' -> info
for (const [mod, ents] of Object.entries(MODULE_ENTITIES)) {
  for (const [ent, def] of Object.entries(ents)) {
    const table = tableFor(mod, ent);
    RECS[`rec_${mod}_${ent}`] = { mod, ent, def, table, byKey: Object.fromEntries(def.fields.map((f) => [f.key, f])) };
  }
}
const REC_BY_TYPE = (mod, ent) => RECS[`rec_${mod}_${ent}`];
const ALL_TABLES = Object.values(RECS).map((r) => r.table);

// Title column of a record type (used to show a link as a name).
const titleCol = (info) => columnFor(info.byKey[info.def.title]);

function fieldSql(info, f, alias = 'r') {
  const col = columnFor(f);
  if (f.type === 'ref') {
    const target = REC_BY_TYPE(info.mod, `${f.ref}`) || null;
    const tinfo = RECS[`rec_${info.mod}_${f.ref}`];
    return `(SELECT t.${titleCol(tinfo)} FROM ${tinfo.table} t WHERE t.id = ${alias}.${col})`;
  }
  return `${alias}.${col}`;
}

function selectList(info) {
  const parts = ['r.id', 'r.import_notes', `${ISO('r.created_at')} AS created_at`, `${ISO('r.updated_at')} AS updated_at`,
    `${ISO('r.deleted_at')} AS deleted_at`, '(SELECT u.auth_subject FROM users u WHERE u.id = r.created_by) AS created_by'];
  info.def.fields.forEach((f, i) => {
    const col = columnFor(f);
    if (f.type === 'number') parts.push(`r.${col}::float8 AS f${i}`);
    else if (f.type === 'date') parts.push(`to_char(r.${col},'YYYY-MM-DD') AS f${i}`);
    else parts.push(`${fieldSql(info, f)} AS f${i}`);
  });
  return parts.join(', ');
}

function rowToDoc(info, row) {
  const doc = {};
  info.def.fields.forEach((f, i) => {
    const v = row[`f${i}`];
    if (v !== null && v !== undefined) doc[f.key] = v;
    else if (f.type === 'ref' && row.import_notes && row.import_notes[f.key] != null) doc[f.key] = row.import_notes[f.key];
  });
  doc.createdAt = row.created_at; doc.updatedAt = row.updated_at;
  if (row.created_by) doc.createdBy = row.created_by;
  return doc;
}

// ---- JS-side where/order/limit for the small collections (members, roles, orgs, payments ...)
function applyQuery(rows, { where = [], orderBy, limit } = {}) {
  let out = rows;
  for (const [field, op, value] of where) {
    if (op === '==') out = out.filter((r) => r[field] === value);
    else if (op === '>=') out = out.filter((r) => r[field] >= value);
    else throw new Error('Only == and >= filters are supported.');
  }
  if (orderBy) {
    const [field, dir = 'asc'] = orderBy;
    out = [...out].sort((a, b) => (a[field] < b[field] ? -1 : a[field] > b[field] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
  }
  return limit ? out.slice(0, limit) : out;
}

// ---- path parsing
function parsePath(path) {
  const p = path.split('/');
  if (p[0] === 'organizations') {
    if (p.length === 1) return { kind: 'orgs', coll: true };
    const orgId = p[1];
    if (p.length === 2) return { kind: 'org', orgId, id: orgId };
    const sub = p[2];
    const coll = p.length === 3;
    const id = p[3];
    if (['roles', 'members', 'auditLogs', 'trash'].includes(sub)) return { kind: sub, orgId, id, coll };
    if (RECS[sub]) return { kind: 'rec', orgId, id, coll, info: RECS[sub] };
  }
  if (['userIndex', 'platformAdmins', 'paymentIntents', 'platformAuditLogs'].includes(p[0])) return { kind: p[0], coll: p.length === 1, id: p[1] };
  throw new Error(`Unsupported path: ${path}`);
}

// ---------------------------------------------------------------- executor
// Wraps one database connection. Every statement first states which organization it acts for.
class Exec {
  constructor(client, local) { this.client = client; this.local = local; this.locked = new Set(); }
  async q(ctx, sql, params = []) {
    await this.client.query('SELECT set_config($1,$2,$3), set_config($4,$5,$3)', ['app.organization_id', ctx.org || '', this.local, 'app.platform', ctx.org ? '' : 'on']);
    return (await this.client.query(sql, params)).rows;
  }
  async lock(key) {
    if (!this.local || this.locked.has(key)) return;
    this.locked.add(key);
    await this.client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
  }
}
const ctxOf = (parsed) => (parsed.orgId && parsed.kind !== 'orgs' ? { org: parsed.orgId } : {});

// ---------------------------------------------------------------- handlers
async function ensureUser(x, uid, { email, displayName, createdAt } = {}) {
  const rows = await x.q({}, `INSERT INTO users (auth_subject, email, display_name, created_at)
    VALUES ($1, $2, $3, COALESCE($4::timestamptz, now()))
    ON CONFLICT (auth_subject) DO UPDATE SET
      email = CASE WHEN $5::boolean THEN EXCLUDED.email ELSE users.email END,
      display_name = COALESCE($3, users.display_name)
    RETURNING id`, [uid, email || `${uid}@unknown.invalid`, displayName ?? null, createdAt || null, Boolean(email)]);
  return rows[0].id;
}
const userIdOf = async (x, uid) => (uid ? (await x.q({}, 'SELECT id FROM users WHERE auth_subject = $1', [uid]))[0]?.id : null) || null;

// ----- organizations
const ORG_SELECT = `SELECT o.id, o.name, o.organization_type AS type, o.status, ${ISO('o.created_at')} AS created_at, s.settings,
  COALESCE((SELECT array_agg(m.module_key ORDER BY m.module_key) FROM organization_modules om JOIN module_catalog m ON m.id = om.module_id
            WHERE om.organization_id = o.id AND om.status = 'active'), '{}') AS modules,
  (SELECT json_build_object('id', p.plan_key, 'exp', COALESCE(sub.trial_end, sub.current_period_end)) FROM subscriptions sub JOIN plans p ON p.id = sub.plan_id
    WHERE sub.organization_id = o.id ORDER BY sub.created_at DESC, sub.id LIMIT 1) AS plan
  FROM organizations o LEFT JOIN organization_settings s ON s.organization_id = o.id`;

function orgDoc(r) {
  const { ownerUid, ...extra } = r.settings || {};
  const doc = { name: r.name, type: r.type, status: r.status, modules: r.modules || [], ownerUid, createdAt: r.created_at, ...extra };
  if (r.plan) doc.plan = { id: r.plan.id, expiresAt: r.plan.exp ? new Date(r.plan.exp).toISOString() : null };
  if (doc.ownerUid === undefined) delete doc.ownerUid;
  return doc;
}

async function syncModules(x, orgId, mods) {
  await x.q({ org: orgId }, "UPDATE organization_modules SET status='inactive', deactivated_at=now() WHERE organization_id=$1 AND status='active'", [orgId]);
  for (const m of mods) {
    const r = await x.q({ org: orgId }, `INSERT INTO organization_modules (organization_id, module_id, status, activated_at)
      SELECT $1, id, 'active', now() FROM module_catalog WHERE module_key = $2
      ON CONFLICT (organization_id, module_id) DO UPDATE SET status='active', activated_at=now(), deactivated_at=NULL RETURNING id`, [orgId, m]);
    if (!r.length) throw new Error(`Unknown module ${m}`);
  }
}

async function syncPlan(x, orgId, plan) {
  const status = plan.id === 'trial' ? 'trial' : 'active';
  const isTrial = plan.id === 'trial';
  const params = [orgId, plan.id, status, isTrial ? null : plan.expiresAt || null, isTrial ? plan.expiresAt || null : null];
  const upd = await x.q({ org: orgId }, `UPDATE subscriptions SET plan_id = (SELECT id FROM plans WHERE plan_key=$2), status=$3, current_period_end=$4, trial_end=$5
    WHERE organization_id=$1 AND status IN ('trial','active','past_due','grace_period') RETURNING id`, params);
  if (upd.length) return;
  const ins = await x.q({ org: orgId }, `INSERT INTO subscriptions (organization_id, plan_id, status, current_period_end, trial_end)
    SELECT $1, id, $3, $4, $5 FROM plans WHERE plan_key=$2 RETURNING id`, params);
  if (!ins.length) throw new Error(`Unknown plan ${plan.id}`);
}

const orgs = {
  async get(x, p) { if (!isUuid(p.orgId)) return null; const r = await x.q({ org: p.orgId }, `${ORG_SELECT} WHERE o.id = $1`, [p.orgId]); return r[0] ? orgDoc(r[0]) : null; },
  async list(x, p, opts) { const r = await x.q({}, `${ORG_SELECT} ORDER BY o.created_at, o.id`); return applyQuery(r.map((o) => ({ id: o.id, ...orgDoc(o) })), opts); },
  async set(x, p, d) {
    const id = p.orgId;
    await x.q({ org: id }, `INSERT INTO organizations (id, name, organization_type, status, created_at) VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz, now()))
      ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, organization_type=EXCLUDED.organization_type, status=EXCLUDED.status`, [id, d.name, d.type, d.status || 'active', d.createdAt || null]);
    const { name, type, status, modules, createdAt, plan, ...settings } = d;
    await x.q({ org: id }, `INSERT INTO organization_settings (organization_id, settings) VALUES ($1,$2::jsonb)
      ON CONFLICT (organization_id) DO UPDATE SET settings = EXCLUDED.settings`, [id, JSON.stringify(settings)]);
    await syncModules(x, id, modules || []);
    if (plan) await syncPlan(x, id, plan);
  },
  async update(x, p, patch) {
    const cur = await orgs.get(x, p);
    if (!cur) throw new Error(`Cannot update missing document organizations/${p.orgId}`);
    const { name, type, status, modules, plan, createdAt, ...settings } = patch;
    if (name !== undefined || type !== undefined || status !== undefined) {
      await x.q({ org: p.orgId }, 'UPDATE organizations SET name=COALESCE($2,name), organization_type=COALESCE($3,organization_type), status=COALESCE($4,status) WHERE id=$1', [p.orgId, name ?? null, type ?? null, status ?? null]);
    }
    if (Object.keys(settings).length) {
      await x.q({ org: p.orgId }, 'UPDATE organization_settings SET settings = settings || $2::jsonb WHERE organization_id=$1', [p.orgId, JSON.stringify(settings)]);
    }
    if (modules) await syncModules(x, p.orgId, modules);
    if (plan) await syncPlan(x, p.orgId, plan);
  },
  async del() { throw new Error('Deleting an organization is not supported.'); },
};

// ----- roles
const ROLE_SELECT = `SELECT r.id, r.role_key, r.name, r.is_system,
  COALESCE((SELECT array_agg(p.permission_key ORDER BY p.permission_key) FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = r.id), '{}') AS permissions
  FROM roles r`;
const roleDoc = (r) => ({ name: r.name, permissions: r.permissions, builtIn: r.is_system });

const roles = {
  async get(x, p) { const r = await x.q({ org: p.orgId }, `${ROLE_SELECT} WHERE r.role_key = $2 AND (r.organization_id IS NULL OR r.organization_id = $1)`, [p.orgId, p.id]); return r[0] ? roleDoc(r[0]) : null; },
  async list(x, p, opts) { const r = await x.q({ org: p.orgId }, `${ROLE_SELECT} WHERE r.organization_id IS NULL OR r.organization_id = $1 ORDER BY r.is_system DESC, r.created_at, r.role_key`, [p.orgId]); return applyQuery(r.map((o) => ({ id: o.role_key, ...roleDoc(o) })), opts); },
  async set(x, p, d) {
    if (d.builtIn && BUILT_IN_ROLES[p.id]) return; // the standard roles are shared, not copied per organization
    const r = await x.q({ org: p.orgId }, 'INSERT INTO roles (organization_id, role_key, name, is_system) VALUES ($1,$2,$3,false) RETURNING id', [p.orgId, p.id, d.name]);
    await rolePerms(x, p.orgId, r[0].id, d.permissions || []);
  },
  async update(x, p, patch) {
    const r = await x.q({ org: p.orgId }, 'SELECT id FROM roles WHERE organization_id=$1 AND role_key=$2', [p.orgId, p.id]);
    if (!r.length) throw new Error(`Cannot update missing document ${p.id}`);
    if (patch.name !== undefined) await x.q({ org: p.orgId }, 'UPDATE roles SET name=$2 WHERE id=$1', [r[0].id, patch.name]);
    if (patch.permissions) { await x.q({ org: p.orgId }, 'DELETE FROM role_permissions WHERE role_id=$1', [r[0].id]); await rolePerms(x, p.orgId, r[0].id, patch.permissions); }
  },
  async del(x, p) { await x.q({ org: p.orgId }, 'DELETE FROM roles WHERE organization_id=$1 AND role_key=$2', [p.orgId, p.id]); },
};
async function rolePerms(x, orgId, roleId, perms) {
  if (!perms.length) return;
  await x.q({ org: orgId }, 'INSERT INTO role_permissions (role_id, permission_id) SELECT $1, id FROM permissions WHERE permission_key = ANY($2) ON CONFLICT DO NOTHING', [roleId, perms]);
}

// ----- members
const MEMBER_SELECT = `SELECT u.auth_subject AS uid, u.email, u.display_name, r.role_key, m.status, ${ISO('m.created_at')} AS created_at
  FROM organization_memberships m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = m.role_id`;
const memberDoc = (r) => ({ email: r.email, displayName: r.display_name, roleId: r.role_key, status: r.status === 'suspended' ? 'inactive' : r.status, createdAt: r.created_at });
const memStatus = (s) => (s === 'inactive' ? 'suspended' : s || 'active');

const members = {
  async get(x, p) { const r = await x.q({ org: p.orgId }, `${MEMBER_SELECT} WHERE m.organization_id=$1 AND u.auth_subject=$2`, [p.orgId, p.id]); return r[0] ? memberDoc(r[0]) : null; },
  async list(x, p, opts) { const r = await x.q({ org: p.orgId }, `${MEMBER_SELECT} WHERE m.organization_id=$1 ORDER BY m.created_at, u.auth_subject`, [p.orgId]); return applyQuery(r.map((o) => ({ id: o.uid, ...memberDoc(o) })), opts); },
  async set(x, p, d) {
    const uid = await ensureUser(x, p.id, { email: d.email, displayName: d.displayName, createdAt: d.createdAt });
    const role = await x.q({ org: p.orgId }, 'SELECT id FROM roles WHERE role_key=$2 AND (organization_id IS NULL OR organization_id=$1)', [p.orgId, d.roleId]);
    if (!role.length) throw new Error(`Unknown role ${d.roleId}`);
    await x.q({ org: p.orgId }, `INSERT INTO organization_memberships (organization_id, user_id, role_id, status, joined_at, created_at)
      VALUES ($1,$2,$3,$4,now(),COALESCE($5::timestamptz, now()))
      ON CONFLICT (organization_id, user_id) DO UPDATE SET role_id=EXCLUDED.role_id, status=EXCLUDED.status`, [p.orgId, uid, role[0].id, memStatus(d.status), d.createdAt || null]);
  },
  async update(x, p, patch) {
    const cur = await members.get(x, p);
    if (!cur) throw new Error(`Cannot update missing document members/${p.id}`);
    const uid = await userIdOf(x, p.id);
    if (patch.roleId !== undefined) {
      const role = await x.q({ org: p.orgId }, 'SELECT id FROM roles WHERE role_key=$2 AND (organization_id IS NULL OR organization_id=$1)', [p.orgId, patch.roleId]);
      if (!role.length) throw new Error(`Unknown role ${patch.roleId}`);
      await x.q({ org: p.orgId }, 'UPDATE organization_memberships SET role_id=$3 WHERE organization_id=$1 AND user_id=$2', [p.orgId, uid, role[0].id]);
    }
    if (patch.status !== undefined) await x.q({ org: p.orgId }, 'UPDATE organization_memberships SET status=$3 WHERE organization_id=$1 AND user_id=$2', [p.orgId, uid, memStatus(patch.status)]);
    if (patch.email !== undefined || patch.displayName !== undefined) await x.q({}, 'UPDATE users SET email=COALESCE($2,email), display_name=COALESCE($3,display_name) WHERE id=$1', [uid, patch.email ?? null, patch.displayName ?? null]);
  },
  async del(x, p) { await x.q({ org: p.orgId }, 'DELETE FROM organization_memberships WHERE organization_id=$1 AND user_id=(SELECT id FROM users WHERE auth_subject=$2)', [p.orgId, p.id]); },
};

// ----- userIndex (derived from memberships: which organization is this sign-in in?)
const userIndex = {
  async get(x, p) { const r = await x.q({}, 'SELECT m.organization_id AS org FROM organization_memberships m JOIN users u ON u.id=m.user_id WHERE u.auth_subject=$1', [p.id]); return r[0] ? { orgId: r[0].org } : null; },
  async list(x, p, opts) { const r = await x.q({}, 'SELECT u.auth_subject AS id, m.organization_id AS org FROM organization_memberships m JOIN users u ON u.id=m.user_id'); return applyQuery(r.map((o) => ({ id: o.id, orgId: o.org })), opts); },
  async set() { /* the membership row IS the index */ },
  async update() {},
  async del() {},
};

// ----- platform admins
const platformAdmins = {
  async get(x, p) { const r = await x.q({}, 'SELECT a.role FROM platform_admins a JOIN users u ON u.id=a.user_id WHERE u.auth_subject=$1 AND a.status=\'active\'', [p.id]); return r[0] ? { role: r[0].role } : null; },
  async list(x, p, opts) { const r = await x.q({}, 'SELECT u.auth_subject AS id, a.role FROM platform_admins a JOIN users u ON u.id=a.user_id'); return applyQuery(r.map((o) => ({ id: o.id, role: o.role })), opts); },
  async set(x, p, d) {
    const uid = await ensureUser(x, p.id, {});
    await x.q({}, 'INSERT INTO platform_admins (user_id, role) VALUES ($1,$2) ON CONFLICT (user_id) DO UPDATE SET role=EXCLUDED.role', [uid, d.role]);
  },
  async update(x, p, patch) { if (patch.role) await x.q({}, 'UPDATE platform_admins SET role=$2 WHERE user_id=(SELECT id FROM users WHERE auth_subject=$1)', [p.id, patch.role]); },
  async del(x, p) { await x.q({}, 'DELETE FROM platform_admins WHERE user_id=(SELECT id FROM users WHERE auth_subject=$1)', [p.id]); },
};

// ----- payments
const PAY_SELECT = `SELECT t.provider_reference AS id, t.organization_id AS org, u.auth_subject AS uid, p.plan_key, t.amount_minor::float8 AS amount, t.status,
  ${ISO('t.created_at')} AS created_at, ${ISO('t.verified_at')} AS paid_at
  FROM payment_transactions t JOIN plans p ON p.id=t.plan_id LEFT JOIN users u ON u.id=t.initiated_by`;
const payDoc = (r) => { const d = { orgId: r.org, uid: r.uid, planId: r.plan_key, amountKobo: r.amount, status: r.status === 'success' ? 'paid' : r.status, createdAt: r.created_at }; if (r.paid_at) d.paidAt = r.paid_at; return d; };
const payStatus = (s) => (s === 'paid' ? 'success' : s);
const paymentIntents = {
  async get(x, p) { const r = await x.q({}, `${PAY_SELECT} WHERE t.provider_reference=$1`, [p.id]); return r[0] ? payDoc(r[0]) : null; },
  async list(x, p, opts) { const r = await x.q({}, `${PAY_SELECT} ORDER BY t.created_at, t.provider_reference`); return applyQuery(r.map((o) => ({ id: o.id, ...payDoc(o) })), opts); },
  async set(x, p, d) {
    const uid = d.uid ? await ensureUser(x, d.uid, {}) : null;
    await x.q({}, `INSERT INTO payment_transactions (organization_id, plan_id, provider_reference, amount_minor, status, initiated_by, verified_at, created_at)
      SELECT $1, id, $3, $4, $5, $6, $7::timestamptz, COALESCE($8::timestamptz, now()) FROM plans WHERE plan_key=$2`,
    [d.orgId, d.planId, p.id, Math.round(d.amountKobo || 0), payStatus(d.status || 'pending'), uid, d.paidAt || null, d.createdAt || null]);
  },
  async update(x, p, patch) {
    const r = await x.q({}, 'UPDATE payment_transactions SET status=COALESCE($2,status), verified_at=COALESCE($3::timestamptz,verified_at) WHERE provider_reference=$1 RETURNING id', [p.id, patch.status ? payStatus(patch.status) : null, patch.paidAt || null]);
    if (!r.length) throw new Error(`Cannot update missing document paymentIntents/${p.id}`);
  },
  async del(x, p) { await x.q({}, 'DELETE FROM payment_transactions WHERE provider_reference=$1', [p.id]); },
};

// ----- audit
const AUDIT_SELECT = `SELECT a.id, a.action, a.entity_type, a.entity_id, a.metadata, ${ISO('a.created_at')} AS at, u.auth_subject AS actor
  FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id`;
function auditDoc(r) {
  const { targetId: metaTarget, ...meta } = r.metadata || {};
  return { at: r.at, actorUid: r.actor || undefined, action: r.action, targetType: r.entity_type || null, targetId: r.entity_id || metaTarget || null, meta };
}
function auditHandlers(platform) {
  const scope = platform ? 'a.organization_id IS NULL' : 'a.organization_id = $1';
  const ctx = (p) => (platform ? {} : { org: p.orgId });
  const args = (p, extra = []) => (platform ? extra : [p.orgId, ...extra]);
  const n = (i) => `$${platform ? i : i + 1}`;
  return {
    async get(x, p) { const r = await x.q(ctx(p), `${AUDIT_SELECT} WHERE ${scope} AND a.id=${n(1)}`, args(p, [p.id])); return r[0] ? auditDoc(r[0]) : null; },
    async list(x, p, opts = {}) {
      const desc = opts.orderBy && opts.orderBy[0] === 'at' && opts.orderBy[1] === 'desc';
      const lim = opts.limit ? ` LIMIT ${Math.min(Number(opts.limit), 100000)}` : '';
      const r = await x.q(ctx(p), `${AUDIT_SELECT} WHERE ${scope} ORDER BY a.created_at ${desc ? 'DESC' : 'ASC'}, a.id${lim}`, args(p));
      return applyQuery(r.map((o) => ({ id: o.id, ...auditDoc(o) })), { ...opts, limit: undefined, orderBy: opts.orderBy && !(opts.orderBy[0] === 'at') ? opts.orderBy : undefined });
    },
    async set(x, p, d) {
      const actor = await userIdOf(x, d.actorUid);
      const meta = { ...(d.meta || {}) };
      if (d.targetId && !isUuid(d.targetId)) meta.targetId = d.targetId;
      await x.q(ctx(p), 'INSERT INTO audit_logs (id, organization_id, actor_user_id, action, entity_type, entity_id, metadata, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,COALESCE($8::timestamptz, now()))',
        [p.id, platform ? null : p.orgId, actor, d.action, d.targetType || null, isUuid(d.targetId) ? d.targetId : null, JSON.stringify(meta), d.at || null]);
    },
    async update() { throw new Error('Audit logs cannot be changed.'); },
    async del() { throw new Error('Audit logs cannot be deleted.'); },
  };
}

// ----- records
function whereSql(info, where, params, startIdx = 1) {
  const conds = [];
  for (const [field, op, value] of where) {
    if (op !== '==' && op !== '>=') throw new Error('Only == and >= filters are supported.');
    const sqlOp = op === '==' ? '=' : '>=';
    let expr;
    if (field === 'createdAt') expr = 'r.created_at'; else if (field === 'updatedAt') expr = 'r.updated_at';
    else if (info.byKey[field]) expr = fieldSql(info, info.byKey[field]);
    else { conds.push('false'); continue; }
    params.push(value); conds.push(`${expr} ${sqlOp} $${params.length}`);
  }
  return conds;
}

async function resolveLink(x, orgId, info, f, value) {
  const tinfo = RECS[`rec_${info.mod}_${f.ref}`];
  const r = await x.q({ org: orgId }, `SELECT id FROM ${tinfo.table} WHERE organization_id=$1 AND ${titleCol(tinfo)}=$2 AND deleted_at IS NULL ORDER BY created_at, id LIMIT 1`, [orgId, String(value)]);
  return r[0]?.id || null;
}

// Turns a document into column values. `partial` = only the keys present (an update).
async function docToColumns(x, orgId, info, doc, partial) {
  const cols = {}; const clearNotes = [];
  for (const f of info.def.fields) {
    if (partial && !(f.key in doc)) continue;
    const col = columnFor(f); const v = doc[f.key];
    if (v === undefined || v === null || v === '') { cols[col] = null; clearNotes.push(f.key); continue; }
    if (f.type === 'ref') { const id = await resolveLink(x, orgId, info, f, v); cols[col] = id; if (!id) { cols.__notes = { ...(cols.__notes || {}), [f.key]: v }; } else clearNotes.push(f.key); } else { cols[col] = v; if (f.type === 'number' || f.type === 'select' || f.type === 'date') clearNotes.push(f.key); }
  }
  return { cols, clearNotes };
}

async function upsertRecord(x, orgId, info, id, doc, deletedAt = null) {
  const { cols } = await docToColumns(x, orgId, info, doc, false);
  const notes = cols.__notes; delete cols.__notes;
  const names = Object.keys(cols);
  const createdBy = await userIdOf(x, doc.createdBy);
  const all = ['id', 'organization_id', ...names, 'import_notes', 'created_by', 'created_at', 'updated_at', 'deleted_at'];
  const vals = [id, orgId, ...names.map((c) => cols[c]), notes ? JSON.stringify(notes) : null, createdBy, doc.createdAt || null, doc.updatedAt || null, deletedAt];
  const ph = all.map((c, i) => (c === 'import_notes' ? `$${i + 1}::jsonb` : ['created_at', 'updated_at', 'deleted_at'].includes(c) ? `$${i + 1}::timestamptz` : `$${i + 1}`));
  const idx = (c) => all.indexOf(c) + 1;
  ph[all.indexOf('created_at')] = `COALESCE($${idx('created_at')}::timestamptz, now())`;
  ph[all.indexOf('updated_at')] = `COALESCE($${idx('updated_at')}::timestamptz, $${idx('created_at')}::timestamptz, now())`;
  const set = [...names, 'import_notes', 'updated_at', 'deleted_at'].map((c) => `${c}=EXCLUDED.${c}`).join(', ');
  await x.q({ org: orgId }, `INSERT INTO ${info.table} (${all.join(',')}) VALUES (${ph.join(',')}) ON CONFLICT (id) DO UPDATE SET ${set} WHERE ${info.table}.organization_id = EXCLUDED.organization_id`, vals);
}

const recs = {
  async get(x, p) {
    if (!isUuid(p.id)) return null;
    const r = await x.q({ org: p.orgId }, `SELECT ${selectList(p.info)} FROM ${p.info.table} r WHERE r.organization_id=$1 AND r.id=$2 AND r.deleted_at IS NULL`, [p.orgId, p.id]);
    return r[0] ? rowToDoc(p.info, r[0]) : null;
  },
  async list(x, p, { where = [], orderBy, limit } = {}) {
    const params = [p.orgId];
    const conds = ['r.organization_id=$1', 'r.deleted_at IS NULL', ...whereSql(p.info, where, params)];
    let order = 'r.created_at, r.id';
    if (orderBy) {
      const [field, dir = 'asc'] = orderBy;
      const expr = field === 'createdAt' ? 'r.created_at' : field === 'updatedAt' ? 'r.updated_at' : p.info.byKey[field] ? fieldSql(p.info, p.info.byKey[field]) : 'r.created_at';
      order = `${expr} ${dir === 'desc' ? 'DESC' : 'ASC'} NULLS LAST, r.id`;
    }
    const r = await x.q({ org: p.orgId }, `SELECT ${selectList(p.info)} FROM ${p.info.table} r WHERE ${conds.join(' AND ')} ORDER BY ${order}${limit ? ` LIMIT ${Math.min(Number(limit), 100000)}` : ''}`, params);
    return r.map((row) => ({ id: row.id, ...rowToDoc(p.info, row) }));
  },
  async count(x, p, where = []) {
    const params = [p.orgId];
    const conds = ['r.organization_id=$1', 'r.deleted_at IS NULL', ...whereSql(p.info, where, params)];
    return Number((await x.q({ org: p.orgId }, `SELECT count(*) AS n FROM ${p.info.table} r WHERE ${conds.join(' AND ')}`, params))[0].n);
  },
  async set(x, p, d) { if (!isUuid(p.id)) throw new Error('Record ids must be UUIDs.'); await upsertRecord(x, p.orgId, p.info, p.id, d, null); },
  async update(x, p, patch) {
    const cur = isUuid(p.id) ? await x.q({ org: p.orgId }, `SELECT id FROM ${p.info.table} WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL`, [p.orgId, p.id]) : [];
    if (!cur.length) throw new Error(`Cannot update missing document ${p.id}`);
    const { cols, clearNotes } = await docToColumns(x, p.orgId, p.info, patch, true);
    const notes = cols.__notes; delete cols.__notes;
    const sets = []; const params = [p.orgId, p.id];
    for (const [c, v] of Object.entries(cols)) { params.push(v); sets.push(`${c}=$${params.length}`); }
    params.push(patch.updatedAt || null); sets.push(`updated_at=COALESCE($${params.length}::timestamptz, now())`);
    params.push(JSON.stringify(notes || {})); params.push(clearNotes);
    sets.push(`import_notes = NULLIF((COALESCE(import_notes,'{}'::jsonb) - $${params.length}::text[]) || $${params.length - 1}::jsonb, '{}'::jsonb)`);
    await x.q({ org: p.orgId }, `UPDATE ${p.info.table} SET ${sets.join(', ')} WHERE organization_id=$1 AND id=$2`, params);
  },
  async del(x, p) {
    if (!isUuid(p.id)) return;
    // A row already moved to the recycle bin stays there; only a live row is really deleted.
    await x.q({ org: p.orgId }, `DELETE FROM ${p.info.table} WHERE organization_id=$1 AND id=$2 AND deleted_at IS NULL`, [p.orgId, p.id]);
  },
};

// ----- trash (soft-deleted rows of the record tables)
async function trashTablesWithRows(x, orgId) {
  const sql = ALL_TABLES.map((t) => `(SELECT '${t}' AS t FROM ${t} WHERE organization_id=$1 AND deleted_at IS NOT NULL LIMIT 1)`).join(' UNION ALL ');
  return (await x.q({ org: orgId }, sql, [orgId])).map((r) => r.t);
}
const infoByTable = (t) => Object.values(RECS).find((i) => i.table === t);
const trashDoc = (info, row) => ({ moduleId: info.mod, entity: info.ent, data: rowToDoc(info, row), deletedAt: row.deleted_at });

const trash = {
  async get(x, p) {
    if (!isUuid(p.id)) return null;
    for (const t of await trashTablesWithRows(x, p.orgId)) {
      const info = infoByTable(t);
      const r = await x.q({ org: p.orgId }, `SELECT ${selectList(info)} FROM ${info.table} r WHERE r.organization_id=$1 AND r.id=$2 AND r.deleted_at IS NOT NULL`, [p.orgId, p.id]);
      if (r[0]) return trashDoc(info, r[0]);
    }
    return null;
  },
  async list(x, p, opts) {
    const out = [];
    for (const t of await trashTablesWithRows(x, p.orgId)) {
      const info = infoByTable(t);
      const r = await x.q({ org: p.orgId }, `SELECT ${selectList(info)} FROM ${info.table} r WHERE r.organization_id=$1 AND r.deleted_at IS NOT NULL ORDER BY r.deleted_at DESC LIMIT 1000`, [p.orgId]);
      for (const row of r) out.push({ id: row.id, ...trashDoc(info, row) });
    }
    return applyQuery(out, opts);
  },
  async set(x, p, d) {
    const info = REC_BY_TYPE(d.moduleId, d.entity);
    if (!info) throw new Error(`Unknown record type ${d.moduleId}/${d.entity}`);
    await upsertRecord(x, p.orgId, info, p.id, d.data || {}, d.deletedAt || new Date().toISOString());
  },
  async update(x, p, patch) {
    if (!patch.deletedAt) throw new Error('Recycle-bin items can only change their deletion date.');
    for (const t of await trashTablesWithRows(x, p.orgId)) {
      await x.q({ org: p.orgId }, `UPDATE ${t} SET deleted_at=$3::timestamptz WHERE organization_id=$1 AND id=$2 AND deleted_at IS NOT NULL`, [p.orgId, p.id, patch.deletedAt]);
    }
  },
  async del(x, p) {
    if (!isUuid(p.id)) return;
    for (const t of await trashTablesWithRows(x, p.orgId)) {
      await x.q({ org: p.orgId }, `DELETE FROM ${t} WHERE organization_id=$1 AND id=$2 AND deleted_at IS NOT NULL`, [p.orgId, p.id]);
    }
  },
};

const H = {
  orgs, org: orgs, roles, members, userIndex, platformAdmins, paymentIntents, trash, rec: recs,
  auditLogs: auditHandlers(false), platformAuditLogs: auditHandlers(true),
};
// Keys used to serialise transactions that touch the same organization (or payment).
const lockKey = (p) => (p.orgId ? `org:${p.orgId}` : p.kind === 'paymentIntents' && p.id ? `pay:${p.id}` : null);

// ---------------------------------------------------------------- store
class PostgresTx {
  constructor(x) { this.x = x; this.ops = []; }
  _guard() { if (this.ops.length) throw new Error('Reads must come before writes in a transaction.'); }
  async get(path) { this._guard(); return this.store._get(this.x, path); }
  async list(path, opts) { this._guard(); return this.store._list(this.x, path, opts); }
  set(path, data) { this.ops.push(['set', path, data]); }
  update(path, patch) { this.ops.push(['update', path, patch]); }
  delete(path) { this.ops.push(['del', path]); }
}

class PostgresStore {
  constructor(pool) { this.pool = pool; this.ready = null; }

  // Creates the reference data (permissions, standard roles, plans, module catalog). Safe to repeat.
  async init() {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.platform','on',true)");
      await seedReference(c);
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
  }

  async _with(fn) {
    if (this.ready) await this.ready;
    const c = await this.pool.connect();
    try { return await fn(new Exec(c, false)); } finally { c.release(); }
  }
  _handler(path) { const p = parsePath(path); return [p, H[p.kind]]; }
  async _get(x, path) { const [p, h] = this._handler(path); return h.get(x, p); }
  async _list(x, path, opts = {}) { const [p, h] = this._handler(path); return h.list(x, p, opts); }

  get(path) { return this._with((x) => this._get(x, path)); }
  list(path, opts) { return this._with((x) => this._list(x, path, opts)); }
  async count(path, where = []) {
    const [p, h] = this._handler(path);
    if (h.count) return this._with((x) => h.count(x, p, where));
    return (await this.list(path, { where })).length;
  }
  set(path, data) { return this.transaction(async (tx) => tx.set(path, data)); }
  update(path, patch) { return this.transaction(async (tx) => tx.update(path, patch)); }
  delete(path) { return this.transaction(async (tx) => tx.delete(path)); }

  async transaction(fn) {
    if (this.ready) await this.ready;
    const c = await this.pool.connect();
    const x = new Exec(c, true);
    const tx = new PostgresTx(x); tx.store = this;
    // Take the organization lock as soon as a transaction touches an organization, so two requests for the same organization never interleave.
    const wrap = (name) => { const orig = tx[name].bind(tx); tx[name] = async (path, ...a) => { const [p] = this._handler(path); const k = lockKey(p); if (k) await x.lock(k); return orig(path, ...a); }; };
    wrap('get'); wrap('list');
    try {
      await c.query('BEGIN');
      const result = await fn(tx);
      for (const [op, path, data] of tx.ops) {
        const [p, h] = this._handler(path);
        const k = lockKey(p); if (k) await x.lock(k);
        await h[op](x, p, data);
      }
      await c.query('COMMIT');
      return result;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { c.release(); }
  }
}

module.exports = { PostgresStore, ALL_TABLES };
