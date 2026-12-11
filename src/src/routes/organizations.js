const express = require('express');
const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writeAudit } = require('../audit');
const { BUILT_IN_ROLES, ORGANIZATION_TYPES } = require('../permissions');
const { authenticate, tenant, requirePermission } = require('../middleware/access');

const createSchema = z.object({
  name: z.string().trim().min(2).max(100),
  type: z.enum(ORGANIZATION_TYPES),
  adminName: z.string().trim().min(1).max(100),
}).strict();

const updateSchema = z.object({
  name: z.string().trim().min(2).max(100),
}).strict();

function publicOrg(orgId, org) {
  return { id: orgId, name: org.name, type: org.type, status: org.status, modules: org.modules, createdAt: org.createdAt };
}

module.exports = function organizationRoutes({ store, auth, limiters, requireVerifiedEmail }) {
  const router = express.Router();

  // Register a new organization. The caller becomes its first administrator.
  router.post('/organizations', limiters.register, authenticate(auth), async (req, res) => {
    if (requireVerifiedEmail && !req.user.emailVerified) {
      throw new AppError(403, 'EMAIL_NOT_VERIFIED', 'Please verify your email address first. We sent you a link.');
    }
    const body = parse(createSchema, req.body);
    const { uid, email } = req.user;
    const orgId = randomUUID();
    const now = new Date().toISOString();

    await store.transaction(async (tx) => {
      // Each account belongs to exactly one organization.
      if (await tx.get(`userIndex/${uid}`)) {
        throw new AppError(409, 'ALREADY_IN_ORGANIZATION', 'This account already belongs to an organization.');
      }
      tx.set(`organizations/${orgId}`, {
        name: body.name, type: body.type, status: 'active', modules: [], ownerUid: uid, createdAt: now,
      });
      for (const [roleId, role] of Object.entries(BUILT_IN_ROLES)) {
        tx.set(`organizations/${orgId}/roles/${roleId}`, { name: role.name, permissions: role.permissions, builtIn: true });
      }
      tx.set(`organizations/${orgId}/members/${uid}`, {
        email, displayName: body.adminName, roleId: 'org_admin', status: 'active', createdAt: now,
      });
      tx.set(`userIndex/${uid}`, { orgId });
      writeAudit(tx, orgId, { actorUid: uid, action: 'organization.created', targetType: 'organization', targetId: orgId });
    });

    // The claim lets Firestore security rules recognise the user's organization.
    // Access in this API never depends on it (the database is the source of truth).
    let claimsPending = false;
    try {
      await auth.setClaims(uid, { orgId });
    } catch {
      claimsPending = true;
    }
    res.status(201).json({ organization: { id: orgId, name: body.name, type: body.type, status: 'active' }, claimsPending });
  });

  router.get('/organization', authenticate(auth), tenant(store), requirePermission('organization.read'), (req, res) => {
    res.json({ organization: publicOrg(req.ctx.orgId, req.ctx.org) });
  });

  router.patch('/organization', authenticate(auth), tenant(store), requirePermission('organization.manage'), async (req, res) => {
    const body = parse(updateSchema, req.body);
    const { orgId } = req.ctx;
    await store.transaction(async (tx) => {
      const org = await tx.get(`organizations/${orgId}`);
      tx.update(`organizations/${orgId}`, { name: body.name });
      writeAudit(tx, orgId, {
        actorUid: req.user.uid, action: 'organization.updated', targetType: 'organization', targetId: orgId,
        meta: { from: org.name, to: body.name },
      });
    });
    res.json({ organization: publicOrg(orgId, { ...req.ctx.org, name: body.name }) });
  });

  return router;
};
