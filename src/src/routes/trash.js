const express = require('express');
const { AppError } = require('../errors');
const { writeAudit } = require('../audit');
const { MODULE_ENTITIES } = require('../moduleSchemas');
const { authenticate, tenant, requirePermission } = require('../middleware/access');
const { invalidate } = require('./reports');

const KEEP_DAYS = 30;
const DAY = 86400000;

// The recycle bin: deleted records wait here for 30 days. Anyone who can write records can restore them.
module.exports = function trashRoutes({ store, auth }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];
  const col = (orgId) => `organizations/${orgId}/trash`;

  router.get('/trash', ...base, requirePermission('records.write'), async (req, res) => {
    const rows = await store.list(col(req.ctx.orgId), { orderBy: ['deletedAt', 'desc'], limit: 200 });
    const cutoff = Date.now() - KEEP_DAYS * DAY;
    const items = [];
    for (const r of rows) {
      if (Date.parse(r.deletedAt) < cutoff) { await store.delete(`${col(req.ctx.orgId)}/${r.id}`); continue; } // tidy up expired items
      const def = MODULE_ENTITIES[r.moduleId]?.[r.entity];
      if (!def) continue;
      items.push({
        id: r.id, moduleId: r.moduleId, entity: r.entity, kind: def.label,
        title: String(r.data?.[def.title] ?? '(no name)'), deletedAt: r.deletedAt,
        expiresAt: new Date(Date.parse(r.deletedAt) + KEEP_DAYS * DAY).toISOString(),
      });
    }
    res.json({ items, keepDays: KEEP_DAYS });
  });

  router.post('/trash/:id/restore', ...base, requirePermission('records.write'), async (req, res) => {
    const { orgId } = req.ctx;
    await store.transaction(async (tx) => {
      const item = await tx.get(`${col(orgId)}/${req.params.id}`);
      if (!item) throw new AppError(404, 'NOT_FOUND', 'Item not found in the recycle bin.');
      if (!MODULE_ENTITIES[item.moduleId]?.[item.entity]) throw new AppError(404, 'NOT_FOUND', 'That record type no longer exists.');
      const target = `organizations/${orgId}/rec_${item.moduleId}_${item.entity}/${req.params.id}`;
      tx.set(target, { ...item.data, updatedAt: new Date().toISOString() });
      tx.delete(`${col(orgId)}/${req.params.id}`);
      writeAudit(tx, orgId, { actorUid: req.user.uid, action: 'record.restored', targetType: `${item.moduleId}.${item.entity}`, targetId: req.params.id });
    });
    invalidate(store, orgId);
    res.json({ restored: true });
  });

  router.delete('/trash/:id', ...base, requirePermission('records.write'), async (req, res) => {
    const { orgId } = req.ctx;
    await store.transaction(async (tx) => {
      const item = await tx.get(`${col(orgId)}/${req.params.id}`);
      if (!item) throw new AppError(404, 'NOT_FOUND', 'Item not found in the recycle bin.');
      tx.delete(`${col(orgId)}/${req.params.id}`);
      writeAudit(tx, orgId, { actorUid: req.user.uid, action: 'record.purged', targetType: `${item.moduleId}.${item.entity}`, targetId: req.params.id });
    });
    res.status(204).end();
  });

  return router;
};
