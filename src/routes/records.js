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
// Looked up by title inside this organization's own collection, so nothing leaks across tenants.
async function checkLinks(store, orgId, moduleId, def, data) {
  for (const field of def.fields) {
    if (field.type !== 'ref') continue;
    const value = data[field.key];
    if (typeof value !== 'string' || value === '') continue;
    const target = MODULE_ENTITIES[moduleId][field.ref];
    const hit = await store.list(collectionFor(orgId, moduleId, field.ref), { where: [[target.title, '==', value]], limit: 1 });
    if (!hit.length) {
      throw new AppError(400, 'VALIDATION_ERROR', `${field.label}: choose an existing ${target.label.toLowerCase()} from the list.`, { field: field.key });
    }
  }
}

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

  router.get(path, ...base, requirePermission('records.read'), async (req, res) => {
    const { collection } = resolveEntity(req);
    const rows = await store.list(collection, { orderBy: ['createdAt', 'desc'], limit: MAX_LIST });
    res.json({ records: rows, limit: MAX_LIST });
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
    res.json({ options: labels, limit: MAX_OPTIONS });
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
      tx.update(`${collection}/${req.params.id}`, next);
      writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.updated', targetType: `${moduleId}.${entity}`, targetId: req.params.id });
      return { id: req.params.id, ...existing, ...next };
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
      const now = new Date().toISOString();
      await store.transaction(async (tx) => {
        for (const data of good) tx.set(`${collection}/${randomUUID()}`, { ...data, createdAt: now, updatedAt: now, createdBy: req.user.uid });
        writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.imported', targetType: `${moduleId}.${entity}`, meta: { count: good.length } });
      });
      invalidate(store, req.ctx.orgId);
    }
    res.json({ created: good.length, errors });
  });

  return router;
};
