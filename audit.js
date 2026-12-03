const express = require('express');
const { authenticate, tenant, requirePermission } = require('../middleware/access');

module.exports = function auditRoutes({ store, auth }) {
  const router = express.Router();

  router.get('/audit-logs', authenticate(auth), tenant(store), requirePermission('audit.read'), async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const entries = await store.list(`organizations/${req.ctx.orgId}/auditLogs`, { orderBy: ['at', 'desc'], limit });
    res.json({ entries });
  });

  return router;
};
