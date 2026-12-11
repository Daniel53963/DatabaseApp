const express = require('express');
const { z } = require('zod');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writePlatformAudit } = require('../audit');
const { authenticate, platformAdmin } = require('../middleware/access');

const statusSchema = z.object({ status: z.enum(['active', 'suspended']) }).strict();

// Platform staff routes. They see organization names and status only, never members or records.
module.exports = function platformRoutes({ store, auth }) {
  const router = express.Router();

  router.get('/platform/organizations', authenticate(auth), platformAdmin(store), async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const orgs = await store.list('organizations', { limit });
    res.json({ organizations: orgs.map((o) => ({ id: o.id, name: o.name, type: o.type, status: o.status, createdAt: o.createdAt })) });
  });

  router.patch('/platform/organizations/:orgId', authenticate(auth), platformAdmin(store, ['super_admin', 'support_admin']), async (req, res) => {
    const { status } = parse(statusSchema, req.body);
    const { orgId } = req.params;
    await store.transaction(async (tx) => {
      const org = await tx.get(`organizations/${orgId}`);
      if (!org) throw new AppError(404, 'NOT_FOUND', 'Organization not found.');
      tx.update(`organizations/${orgId}`, { status });
      writePlatformAudit(tx, { actorUid: req.platform.uid, action: 'organization.status_changed', targetId: orgId, meta: { from: org.status, to: status } });
    });
    res.json({ organization: { id: orgId, status } });
  });

  return router;
};
