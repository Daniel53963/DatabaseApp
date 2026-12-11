const express = require('express');
const { authenticate, resolveContext } = require('../middleware/access');

module.exports = function meRoutes({ store, auth }) {
  const router = express.Router();

  // Tells the app what to show after sign-in: create-organization screen, dashboard, or "suspended".
  router.get('/me', authenticate(auth), async (req, res) => {
    const { uid, email } = req.user;
    const [ctx, platform] = await Promise.all([
      resolveContext(store, uid),
      store.get(`platformAdmins/${uid}`),
    ]);
    const body = { uid, email, state: ctx.state, platformRole: platform?.role || null, organization: null, member: null, permissions: [] };
    if (ctx.state !== 'none') {
      body.organization = { id: ctx.orgId, name: ctx.org.name, type: ctx.org.type, status: ctx.org.status, modules: ctx.org.modules };
      body.member = { displayName: ctx.member.displayName, roleId: ctx.member.roleId, status: ctx.member.status };
      body.permissions = [...ctx.permissions];
    }
    res.json(body);
  });

  return router;
};
