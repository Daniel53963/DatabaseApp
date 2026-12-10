const express = require('express');
const { z } = require('zod');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writeAudit } = require('../audit');
const { authenticate, tenant, requirePermission, holdsAll } = require('../middleware/access');

const inviteSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  displayName: z.string().trim().min(1).max(100),
  roleId: z.string().min(1).max(100),
}).strict();

const updateSchema = z.object({
  roleId: z.string().min(1).max(100).optional(),
  status: z.enum(['active', 'inactive']).optional(),
}).strict().refine((v) => v.roleId !== undefined || v.status !== undefined, 'Nothing to update.');

const shape = (uid, m) => ({ uid, email: m.email, displayName: m.displayName, roleId: m.roleId, status: m.status });

const { assertWithin } = require('../plans');

module.exports = function memberRoutes({ store, auth, billing = {} }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];

  router.get('/members', ...base, requirePermission('members.read'), async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const members = await store.list(`organizations/${req.ctx.orgId}/members`, { limit });
    res.json({ members: members.map((m) => shape(m.id, m)) });
  });

  // Invite someone: creates their sign-in account and attaches it to THIS organization only.
  router.post('/members', ...base, requirePermission('members.manage'), async (req, res) => {
    const body = parse(inviteSchema, req.body);
    const { orgId } = req.ctx;

    const role = await store.get(`organizations/${orgId}/roles/${body.roleId}`);
    if (!role) throw new AppError(400, 'VALIDATION_ERROR', 'The role does not exist in this organization.');
    if (!holdsAll(req.ctx.permissions, role.permissions)) {
      throw new AppError(403, 'PERMISSION_ESCALATION', 'You cannot assign a role more powerful than your own.');
    }

    await assertWithin(AppError, { enforce: billing.enforce, org: req.ctx.org, kind: 'members', current: await store.count(`organizations/${orgId}/members`) });

    let created;
    try {
      created = await auth.createUser({ email: body.email, displayName: body.displayName });
    } catch (err) {
      if (err.code === 'EMAIL_EXISTS') {
        throw new AppError(409, 'EMAIL_IN_USE', 'This email already has an account. Each account belongs to one organization, so use a different email.');
      }
      throw err;
    }
    const uid = created.uid;

    try {
      await store.transaction(async (tx) => {
        if (await tx.get(`userIndex/${uid}`)) throw new AppError(409, 'ALREADY_IN_ORGANIZATION', 'This account already belongs to an organization.');
        tx.set(`organizations/${orgId}/members/${uid}`, {
          email: body.email, displayName: body.displayName, roleId: body.roleId, status: 'active', createdAt: new Date().toISOString(),
        });
        tx.set(`userIndex/${uid}`, { orgId });
        writeAudit(tx, orgId, { actorUid: req.user.uid, action: 'member.invited', targetType: 'member', targetId: uid, meta: { roleId: body.roleId } });
      });
    } catch (err) {
      await auth.deleteUser(uid).catch(() => {}); // do not leave an orphan sign-in account
      throw err;
    }

    await auth.setClaims(uid, { orgId }).catch(() => {});
    // One-time link so the new member can choose their own password.
    // It is returned once to the inviter and is never stored or logged.
    const passwordSetupLink = await auth.generatePasswordResetLink(body.email);
    // Also email it. If email fails the inviter still has the link above, so the invite never breaks.
    const emailSent = await auth.sendPasswordSetupEmail(body.email).catch(() => false);
    res.status(201).json({ member: shape(uid, { ...body, status: 'active' }), passwordSetupLink, emailSent });
  });

  router.patch('/members/:uid', ...base, requirePermission('members.manage'), async (req, res) => {
    const body = parse(updateSchema, req.body);
    const { orgId } = req.ctx;
    const targetUid = req.params.uid;
    if (targetUid === req.user.uid) {
      throw new AppError(403, 'CANNOT_MODIFY_SELF', 'Ask another administrator to change your own role or status.');
    }

    let updated;
    await store.transaction(async (tx) => {
      // Looked up inside THIS organization only, so another tenant's user is simply "not found".
      const member = await tx.get(`organizations/${orgId}/members/${targetUid}`);
      if (!member) throw new AppError(404, 'NOT_FOUND', 'Member not found.');
      const currentRole = await tx.get(`organizations/${orgId}/roles/${member.roleId}`);
      const newRoleId = body.roleId ?? member.roleId;
      const newRole = body.roleId ? await tx.get(`organizations/${orgId}/roles/${body.roleId}`) : currentRole;
      if (!newRole) throw new AppError(400, 'VALIDATION_ERROR', 'The role does not exist in this organization.');

      // Cannot touch someone stronger than you, and cannot hand out a stronger role than yours.
      if (!holdsAll(req.ctx.permissions, currentRole?.permissions || []) || !holdsAll(req.ctx.permissions, newRole.permissions)) {
        throw new AppError(403, 'PERMISSION_ESCALATION', 'You cannot manage a member or role more powerful than your own.');
      }

      const newStatus = body.status ?? member.status;
      const losesAdmin = member.roleId === 'org_admin' && member.status === 'active' && (newRoleId !== 'org_admin' || newStatus !== 'active');
      if (losesAdmin) {
        const admins = await tx.list(`organizations/${orgId}/members`, { where: [['roleId', '==', 'org_admin'], ['status', '==', 'active']] });
        if (admins.length <= 1) throw new AppError(409, 'LAST_ADMIN', 'An organization must keep at least one active administrator.');
      }

      const patch = { roleId: newRoleId, status: newStatus };
      tx.update(`organizations/${orgId}/members/${targetUid}`, patch);
      writeAudit(tx, orgId, {
        actorUid: req.user.uid, action: 'member.updated', targetType: 'member', targetId: targetUid,
        meta: { roleId: [member.roleId, newRoleId], status: [member.status, newStatus] },
      });
      updated = { ...member, ...patch };
    });

    if (updated.status !== 'active') await auth.revokeSessions(targetUid).catch(() => {});
    res.json({ member: shape(targetUid, updated) });
  });

  return router;
};
