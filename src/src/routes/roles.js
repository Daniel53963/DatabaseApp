const express = require('express');
const { z } = require('zod');
const { randomUUID } = require('node:crypto');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writeAudit } = require('../audit');
const { ALL_PERMISSIONS } = require('../permissions');
const { authenticate, tenant, requirePermission, holdsAll } = require('../middleware/access');

const MAX_ROLES = 30;

const permissionList = z.array(z.enum(ALL_PERMISSIONS)).max(ALL_PERMISSIONS.length)
  .refine((list) => new Set(list).size === list.length, 'Permissions must not repeat.');

const createSchema = z.object({
  name: z.string().trim().min(2).max(50),
  permissions: permissionList,
}).strict();

const updateSchema = z.object({
  name: z.string().trim().min(2).max(50).optional(),
  permissions: permissionList.optional(),
}).strict().refine((v) => v.name !== undefined || v.permissions !== undefined, 'Nothing to update.');

const shape = (id, r) => ({ id, name: r.name, permissions: r.permissions, builtIn: !!r.builtIn });

module.exports = function roleRoutes({ store, auth }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];

  router.get('/roles', ...base, requirePermission('roles.read'), async (req, res) => {
    const roles = await store.list(`organizations/${req.ctx.orgId}/roles`);
    res.json({ roles: roles.map((r) => shape(r.id, r)) });
  });

  router.post('/roles', ...base, requirePermission('roles.manage'), async (req, res) => {
    const body = parse(createSchema, req.body);
    const { orgId } = req.ctx;
    // Nobody can create a role more powerful than themselves.
    if (!holdsAll(req.ctx.permissions, body.permissions)) {
      throw new AppError(403, 'PERMISSION_ESCALATION', 'You cannot grant permissions you do not hold.');
    }
    const id = `custom_${randomUUID()}`;
    await store.transaction(async (tx) => {
      const roles = await tx.list(`organizations/${orgId}/roles`);
      if (roles.length >= MAX_ROLES) throw new AppError(409, 'ROLE_LIMIT', `An organization can have at most ${MAX_ROLES} roles.`);
      if (roles.some((r) => r.name.toLowerCase() === body.name.toLowerCase())) {
        throw new AppError(409, 'ROLE_NAME_TAKEN', 'A role with this name already exists.');
      }
      tx.set(`organizations/${orgId}/roles/${id}`, { name: body.name, permissions: body.permissions, builtIn: false });
      writeAudit(tx, orgId, { actorUid: req.user.uid, action: 'role.created', targetType: 'role', targetId: id, meta: { name: body.name } });
    });
    res.status(201).json({ role: shape(id, { ...body, builtIn: false }) });
  });

  router.patch('/roles/:roleId', ...base, requirePermission('roles.manage'), async (req, res) => {
    const body = parse(updateSchema, req.body);
    const { orgId } = req.ctx;
    const { roleId } = req.params;
    let updated;
    await store.transaction(async (tx) => {
      const role = await tx.get(`organizations/${orgId}/roles/${roleId}`);
      if (!role) throw new AppError(404, 'NOT_FOUND', 'Role not found.');
      if (role.builtIn) throw new AppError(403, 'BUILT_IN_ROLE', 'Built-in roles cannot be changed.');
      // Cannot edit a role stronger than you, and cannot add permissions you lack.
      if (!holdsAll(req.ctx.permissions, role.permissions) || (body.permissions && !holdsAll(req.ctx.permissions, body.permissions))) {
        throw new AppError(403, 'PERMISSION_ESCALATION', 'You cannot grant permissions you do not hold.');
      }
      const patch = {};
      if (body.name !== undefined) {
        const roles = await tx.list(`organizations/${orgId}/roles`);
        if (roles.some((r) => r.id !== roleId && r.name.toLowerCase() === body.name.toLowerCase())) {
          throw new AppError(409, 'ROLE_NAME_TAKEN', 'A role with this name already exists.');
        }
        patch.name = body.name;
      }
      if (body.permissions !== undefined) patch.permissions = body.permissions;
      tx.update(`organizations/${orgId}/roles/${roleId}`, patch);
      writeAudit(tx, orgId, { actorUid: req.user.uid, action: 'role.updated', targetType: 'role', targetId: roleId, meta: { fields: Object.keys(patch) } });
      updated = { ...role, ...patch };
    });
    res.json({ role: shape(roleId, updated) });
  });

  router.delete('/roles/:roleId', ...base, requirePermission('roles.manage'), async (req, res) => {
    const { orgId } = req.ctx;
    const { roleId } = req.params;
    await store.transaction(async (tx) => {
      const role = await tx.get(`organizations/${orgId}/roles/${roleId}`);
      if (!role) throw new AppError(404, 'NOT_FOUND', 'Role not found.');
      if (role.builtIn) throw new AppError(403, 'BUILT_IN_ROLE', 'Built-in roles cannot be deleted.');
      if (!holdsAll(req.ctx.permissions, role.permissions)) {
        throw new AppError(403, 'PERMISSION_ESCALATION', 'You cannot delete a role more powerful than your own.');
      }
      const users = await tx.list(`organizations/${orgId}/members`, { where: [['roleId', '==', roleId]] });
      if (users.length) throw new AppError(409, 'ROLE_IN_USE', 'Reassign the members of this role first.');
      tx.delete(`organizations/${orgId}/roles/${roleId}`);
      writeAudit(tx, orgId, { actorUid: req.user.uid, action: 'role.deleted', targetType: 'role', targetId: roleId, meta: { name: role.name } });
    });
    res.status(204).end();
  });

  return router;
};
