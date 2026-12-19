const express = require('express');
const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writeAudit } = require('../audit');
const { MODULE_ENTITIES, LIMITS } = require('../moduleSchemas');
const { authenticate, tenant, requirePermission } = require('../middleware/access');
const { invalidate } = require('./reports');

const MAX_LIST = 200;
const MAX_OPTIONS = 500;

function fieldSchema(field) {
  switch (field.type) {
    case 'number': {
      const n = z.number().finite().min(-1e12).max(1e12);
      return field.required ? n : n.nullable();
    }
    case 'date':
      return z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => new Date(`${v}T00:00:00Z`).toISOString().startsWith(v), 'Not a real date');
    case 'select': return z.enum(field.options);
    case 'email': return z.string().trim().max(LIMITS.email).email();
    default: return z.string().trim().max(LIMITS[field.type] || LIMITS.text);
  }
}

// Builds a strict validator from the module definition. Unknown fields are rejected.
function buildSchema(entity, partial) {
  const shape = {};
  for (const field of entity.fields) {
    let s = fieldSchema(field);
    if (field.required && typeof s.min === 'function' && field.type !== 'number' && field.type !== 'date') s = s.min(1, 'Required');
    // Optional text-like fields can be cleared by sending an empty string.
    if (!field.required && !['number'].includes(field.type)) s = z.union([s, z.literal('')]);
    shape[field.key] = partial || !field.required ? s.optional() : s;
    // A link may also say exactly which record it means (needed when two records share a name).
    if (field.type === 'ref') shape[`${field.key}Id`] = z.string().uuid().optional();
  }
  return z.object(shape).strict();
}

function resolveEntity(req) {
  const { moduleId, entity } = req.params;
  const mod = Object.hasOwn(MODULE_ENTITIES, moduleId) ? MODULE_ENTITIES[moduleId] : null;
  const def = mod && Object.hasOwn(mod, entity) ? mod[entity] : null;
  if (!def) throw new AppError(404, 'NOT_FOUND', 'Unknown module or record type.');
  if (!(req.ctx.org.modules || []).includes(moduleId)) throw new AppError(409, 'MODULE_DISABLED', 'This module is not switched on.');
  return { def, collection: collectionFor(req.ctx.orgId, moduleId, entity), moduleId, entity };
}

const collectionFor = (orgId, moduleId, entity) => `organizations/${orgId}/rec_${moduleId}_${entity}`;

// A linked field must name a record that exists in the same organization and module.
// The record is found inside this organization's own collection only, so nothing leaks across tenants.
// Besides the name, the link remembers the record's id (`<field>Id`), so a rename can follow it and two
// records with the same name can be told apart. If the name is shared and no id was chosen, the caller is
// asked to choose: nothing is guessed. Fills in data[<field>Id] (and the current name) on success.
async function checkLinks(store, orgId, moduleId, def, data) {
  for (const field of def.fields) {
    if (field.type !== 'ref') continue;
    const idKey = `${field.key}Id`;
    const value = data[field.key];
    const target = MODULE_ENTITIES[moduleId][field.ref];
    const coll = collectionFor(orgId, moduleId, field.ref);
    const clear = value === '' || (value === undefined && data[idKey] === undefined);
    if (clear) { if (value === '') data[idKey] = ''; continue; }
    if (data[idKey]) {
      const hit = await store.get(`${coll}/${data[idKey]}`);
      if (!hit) throw new AppError(400, 'VALIDATION_ERROR', `${field.label}: that ${target.label.toLowerCase()} no longer exists. Choose another.`, { field: field.key });
      data[field.key] = hit[target.title];
      continue;
    }
    const hits = await store.list(coll, { where: [[target.title, '==', value]], limit: 2 });
    if (!hits.length) throw new AppError(400, 'VALIDATION_ERROR', `${field.label}: choose an existing ${target.label.toLowerCase()} from the list.`, { field: field.key });
    if (hits.length > 1) throw new AppError(400, 'VALIDATION_ERROR', `${field.label}: more than one ${target.label.toLowerCase()} is called "${value}". Choose the right one from the list.`, { field: field.key, code: 'AMBIGUOUS_LINK' });
    data[idKey] = hits[0].id;
  }
}

// When a record is renamed, the records that link to it get the new name. Matches by id; older links that
// only have a name are followed too, but only when the old name belonged to exactly one record.
// Returns the writes to make (at most `room`), and whether some had to be left out.
async function renameFollowers(tx, orgId, moduleId, entity, id, oldTitle, newTitle, room = 400) {
  const writes = []; let more = false;
  const siblings = oldTitle ? await tx.list(collectionFor(orgId, moduleId, entity), { where: [[MODULE_ENTITIES[moduleId][entity].title, '==', oldTitle]], limit: 2 }) : [];
  const nameIsUnique = siblings.length <= 1;
  for (const [childEntity, childDef] of Object.entries(MODULE_ENTITIES[moduleId])) {
    for (const f of childDef.fields) {
      if (f.type !== 'ref' || f.ref !== entity) continue;
      const coll = collectionFor(orgId, moduleId, childEntity);
      const byId = await tx.list(coll, { where: [[`${f.key}Id`, '==', id]], limit: room + 1 });
      const seen = new Set();
      for (const row of byId) { if (writes.length >= room) { more = true; break; } seen.add(row.id); writes.push([`${coll}/${row.id}`, { [f.key]: newTitle }]); }
      if (nameIsUnique && oldTitle) {
        const byName = await tx.list(coll, { where: [[f.key, '==', oldTitle]], limit: room + 1 });
        for (const row of byName) {
          if (seen.has(row.id) || row[`${f.key}Id`]) continue; // already handled, or pointing somewhere specific
          if (writes.length >= room) { more = true; break; }
          writes.push([`${coll}/${row.id}`, { [f.key]: newTitle, [`${f.key}Id`]: id }]);
        }
      }
    }
  }
  return { writes, more };
}

const SEARCH_SCAN = 2000; // newest records looked through for one search
const SEARCH_PAGE = 500;
const textOf = (def, r) => def.fields.map((f) => (r[f.key] === undefined || r[f.key] === null ? '' : String(r[f.key]))).join('\u0001').toLowerCase();

const { assertWithin, effectivePlan, limitsFor } = require('../plans');

const csvCell = (v) => {
  let t = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(t)) t = `'${t}`; // stops spreadsheet formula injection
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

module.exports = function recordRoutes({ store, auth, billing = {} }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];
  const path = '/records/:moduleId/:entity';

  // A page of records, newest first. ?limit=1..100 ?cursor=<nextCursor of the last page> ?q=<search words>
  // Without ?limit it behaves as before (newest 200). Searching looks through the newest 2000 records; if that is not
  // enough, `truncated` says so and `nextCursor` lets the person keep searching further back.
  const listQuery = z.object({
    limit: z.coerce.number().int().min(1).max(100).optional(),
    cursor: z.string().regex(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/).optional(),
    q: z.string().trim().max(100).optional(),
  });
  router.get(path, ...base, requirePermission('records.read'), async (req, res) => {
    const { def, collection } = resolveEntity(req);
    const { limit: asked, cursor, q } = parse(listQuery, req.query);
    const limit = asked || MAX_LIST;
    const page = (after, n) => store.list(collection, { orderBy: ['createdAt', 'desc'], where: after ? [['createdAt', '<', after]] : [], limit: n });
    const words = (q || '').toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) {
      const rows = await page(cursor, limit + 1);
      const more = rows.length > limit;
      const records = more ? rows.slice(0, limit) : rows;
      return res.json({ records, limit, nextCursor: more ? records[records.length - 1].createdAt : null });
    }
    const found = []; let after = cursor; let scanned = 0; let exhausted = false;
    while (found.length < limit && scanned < SEARCH_SCAN) {
      const rows = await page(after, SEARCH_PAGE);
      if (!rows.length) { exhausted = true; break; }
      for (let i = 0; i < rows.length; i += 1) {
        scanned += 1;
        const hay = textOf(def, rows[i]);
        if (words.every((w) => hay.includes(w))) { found.push(rows[i]); if (found.length >= limit) { after = rows[i].createdAt; break; } }
        after = rows[i].createdAt;
      }
      if (rows.length < SEARCH_PAGE && found.length < limit) { exhausted = true; break; }
    }
    const done = exhausted && found.length < limit;
    res.json({ records: found, limit, nextCursor: done ? null : after, truncated: !done && found.length < limit, searched: scanned });
  });

  // Download every record of this type (newest 5000) as a spreadsheet file.
  router.get(`${path}/export.csv`, ...base, requirePermission('records.read'), async (req, res) => {
    const { def, collection, moduleId, entity } = resolveEntity(req);
    if (billing.enforce && !limitsFor(effectivePlan(req.ctx.org).id).exports) {
      throw new AppError(402, 'PLAN_LIMIT', 'Export is not part of your current plan. Upgrade to download your data.');
    }
    const rows = await store.list(collection, { orderBy: ['createdAt', 'desc'], limit: 5000 });
    const lines = [def.fields.map((f) => csvCell(f.label)).join(',')];
    for (const r of rows) lines.push(def.fields.map((f) => csvCell(r[f.key])).join(','));
    await store.transaction(async (tx) => {
      writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.exported', targetType: `${moduleId}.${entity}`, meta: { count: rows.length } });
    });
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${moduleId}-${entity}.csv"` });
    res.send(`\uFEFF${lines.join('\r\n')}\r\n`);
  });

  // The values a pick-list can offer: the titles of this record type, newest first, de-duplicated.
  router.get(`${path}/options`, ...base, requirePermission('records.read'), async (req, res) => {
    const { def, collection } = resolveEntity(req);
    const rows = await store.list(collection, { orderBy: ['createdAt', 'desc'], limit: MAX_OPTIONS });
    const labels = [...new Set(rows.map((r) => String(r[def.title] ?? '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    // `items` has every record (so same-named ones can be told apart by `hint`); `options` stays the plain list of names.
    const count = new Map(); rows.forEach((r) => { const t = String(r[def.title] ?? '').trim(); count.set(t, (count.get(t) || 0) + 1); });
    const items = rows.filter((r) => String(r[def.title] ?? '').trim()).map((r) => {
      const label = String(r[def.title]).trim();
      const hint = count.get(label) > 1 ? [def.subtitle && r[def.subtitle], `added ${String(r.createdAt || '').slice(0, 10)}`].filter(Boolean).join(', ') : '';
      return { id: r.id, label, hint };
    }).sort((a, b) => a.label.localeCompare(b.label) || a.hint.localeCompare(b.hint));
    res.json({ options: labels, items, limit: MAX_OPTIONS });
  });

  router.post(path, ...base, requirePermission('records.write'), async (req, res) => {
    const { def, collection, moduleId, entity } = resolveEntity(req);
    const data = parse(buildSchema(def, false), req.body);
    await assertWithin(AppError, { enforce: billing.enforce, org: req.ctx.org, kind: 'records', current: await store.count(collection) });
    await checkLinks(store, req.ctx.orgId, moduleId, def, data);
    const id = randomUUID();
    const now = new Date().toISOString();
    const record = { ...data, createdAt: now, updatedAt: now, createdBy: req.user.uid };
    await store.transaction(async (tx) => {
      tx.set(`${collection}/${id}`, record);
      writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.created', targetType: `${moduleId}.${entity}`, targetId: id });
    });
    invalidate(store, req.ctx.orgId);
    res.status(201).json({ record: { id, ...record } });
  });

  router.patch(`${path}/:id`, ...base, requirePermission('records.write'), async (req, res) => {
    const { def, collection, moduleId, entity } = resolveEntity(req);
    const patch = parse(buildSchema(def, true), req.body);
    if (!Object.keys(patch).length) throw new AppError(400, 'VALIDATION_ERROR', 'Nothing to change.');
    await checkLinks(store, req.ctx.orgId, moduleId, def, patch);
    const updated = await store.transaction(async (tx) => {
      const existing = await tx.get(`${collection}/${req.params.id}`);
      if (!existing) throw new AppError(404, 'NOT_FOUND', 'Record not found.');
      const next = { ...patch, updatedAt: new Date().toISOString() };
      const newTitle = patch[def.title];
      let followers = { writes: [], more: false };
      if (newTitle !== undefined && newTitle !== existing[def.title]) {
        followers = await renameFollowers(tx, req.ctx.orgId, moduleId, entity, req.params.id, existing[def.title], newTitle);
      }
      tx.update(`${collection}/${req.params.id}`, next);
      for (const [p, change] of followers.writes) tx.update(p, change);
      writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.updated', targetType: `${moduleId}.${entity}`, targetId: req.params.id });
      return { id: req.params.id, ...existing, ...next, ...(followers.more ? { linksNotUpdated: true } : {}) };
    });
    invalidate(store, req.ctx.orgId);
    res.json({ record: updated });
  });

  // Deleting moves the record to the recycle bin for 30 days instead of erasing it.
  router.delete(`${path}/:id`, ...base, requirePermission('records.write'), async (req, res) => {
    const { collection, moduleId, entity } = resolveEntity(req);
    await store.transaction(async (tx) => {
      const existing = await tx.get(`${collection}/${req.params.id}`);
      if (!existing) throw new AppError(404, 'NOT_FOUND', 'Record not found.');
      tx.set(`organizations/${req.ctx.orgId}/trash/${req.params.id}`, {
        moduleId, entity, data: existing, deletedAt: new Date().toISOString(), deletedBy: req.user.uid,
      });
      tx.delete(`${collection}/${req.params.id}`);
      writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.deleted', targetType: `${moduleId}.${entity}`, targetId: req.params.id });
    });
    invalidate(store, req.ctx.orgId);
    res.status(204).end();
  });

  // Add many records at once (the app sends spreadsheet rows in batches). Each row is checked on its own.
  const importSchema = z.object({ rows: z.array(z.record(z.string(), z.unknown())).min(1).max(100) }).strict();
  router.post(`${path}/import`, ...base, requirePermission('records.write'), async (req, res) => {
    const { def, collection, moduleId, entity } = resolveEntity(req);
    const { rows } = parse(importSchema, req.body);
    const schema = buildSchema(def, false);
    const current = await store.count(collection);
    const plan = effectivePlan(req.ctx.org);
    const cap = billing.enforce ? limitsFor(plan.id).records : null;
    const room = cap === null ? Infinity : Math.max(cap - current, 0);
    const good = [];
    const errors = [];
    for (let i = 0; i < rows.length; i += 1) {
      if (good.length >= room) { errors.push({ row: i + 1, message: 'Plan limit reached. Upgrade to add more.' }); continue; }
      const parsed = schema.safeParse(rows[i]);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        errors.push({ row: i + 1, message: `${issue.path.join('.') || 'Row'}: ${issue.message}` });
        continue;
      }
      try {
        await checkLinks(store, req.ctx.orgId, moduleId, def, parsed.data);
      } catch (err) {
        if (!(err instanceof AppError)) throw err;
        errors.push({ row: i + 1, message: err.message });
        continue;
      }
      good.push(parsed.data);
    }
    if (good.length) {
      const start = Date.now();
      await store.transaction(async (tx) => {
        // One millisecond apart, so paging by creation time never skips or repeats an imported row.
        good.forEach((data, i) => { const at = new Date(start + i).toISOString(); tx.set(`${collection}/${randomUUID()}`, { ...data, createdAt: at, updatedAt: at, createdBy: req.user.uid }); });
        writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.imported', targetType: `${moduleId}.${entity}`, meta: { count: good.length } });
      });
      invalidate(store, req.ctx.orgId);
    }
    res.json({ created: good.length, errors });
  });

  return router;
};
