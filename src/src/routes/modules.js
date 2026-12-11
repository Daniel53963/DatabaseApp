const express = require('express');
const { z } = require('zod');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writeAudit } = require('../audit');
const { MODULES } = require('../permissions');
const { MODULE_ENTITIES } = require('../moduleSchemas');
const { authenticate, tenant, requirePermission } = require('../middleware/access');

const toggleSchema = z.object({ enabled: z.boolean() }).strict();

const { assertWithin } = require('../plans');

module.exports = function moduleRoutes({ store, auth, billing = {} }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];

  router.get('/modules', ...base, requirePermission('modules.read'), (req, res) => {
    const enabled = new Set(req.ctx.org.modules || []);
    res.json({
      modules: Object.entries(MODULES).map(([id, m]) => ({ id, ...m, enabled: enabled.has(id), entities: MODULE_ENTITIES[id] })),
    });
  });

  router.put('/modules/:moduleId', ...base, requirePermission('modules.manage'), async (req, res) => {
    const { enabled } = parse(toggleSchema, req.body);
    const { moduleId } = req.params;
    if (!Object.hasOwn(MODULES, moduleId)) throw new AppError(404, 'NOT_FOUND', 'Unknown module.');
    const { orgId } = req.ctx;

    await store.transaction(async (tx) => {
      const org = await tx.get(`organizations/${orgId}`);
      if (enabled && !(org.modules || []).includes(moduleId)) {
        await assertWithin(AppError, { enforce: billing.enforce, org, kind: 'modules', current: (org.modules || []).length });
      }
      const set = new Set(org.modules || []);
      if (enabled) set.add(moduleId); else set.delete(moduleId);
      tx.update(`organizations/${orgId}`, { modules: [...set].sort() });
      writeAudit(tx, orgId, {
        actorUid: req.user.uid, action: enabled ? 'module.enabled' : 'module.disabled', targetType: 'module', targetId: moduleId,
      });
    });
    res.json({ module: { id: moduleId, enabled } });
  });

  return router;
};
