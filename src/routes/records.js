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

module.exports = function recordRoutes({ store, auth }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];
  const path = '/records/:moduleId/:entity';

  router.get(path, ...base, requirePermission('records.read'), async (req, res) => {
    const { collection } = resolveEntity(req);
    const rows = await store.list(collection, { orderBy: ['createdAt', 'desc'], limit: MAX_LIST });
    res.json({ records: rows, limit: MAX_LIST });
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

  router.delete(`${path}/:id`, ...base, requirePermission('records.write'), async (req, res) => {
    const { collection, moduleId, entity } = resolveEntity(req);
    await store.transaction(async (tx) => {
      const existing = await tx.get(`${collection}/${req.params.id}`);
      if (!existing) throw new AppError(404, 'NOT_FOUND', 'Record not found.');
      tx.delete(`${collection}/${req.params.id}`);
      writeAudit(tx, req.ctx.orgId, { actorUid: req.user.uid, action: 'record.deleted', targetType: `${moduleId}.${entity}`, targetId: req.params.id });
    });
    invalidate(store, req.ctx.orgId);
    res.status(204).end();
  });

  return router;
};
