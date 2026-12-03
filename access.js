// Who is calling, which organization do they belong to, and what may they do?
// The organization is ALWAYS read from our own database using the verified user id.
// It is never taken from the URL, query string, headers or body.

const { AppError } = require('../errors');

function bearerToken(req) {
  const header = req.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

// Step 1: verify the sign-in token and remember who the caller is.
function authenticate(auth) {
  return async (req, _res, next) => {
    const token = bearerToken(req);
    if (!token) throw new AppError(401, 'UNAUTHENTICATED', 'Sign in required.');
    req.user = await auth.verifyIdToken(token);
    next();
  };
}

// Looks up the caller's organization, membership and permissions.
async function resolveContext(store, uid) {
  const index = await store.get(`userIndex/${uid}`);
  if (!index) return { state: 'none' };
  const orgId = index.orgId;
  const [org, member] = await Promise.all([
    store.get(`organizations/${orgId}`),
    store.get(`organizations/${orgId}/members/${uid}`),
  ]);
  if (!org || !member) return { state: 'none' };
  if (org.status !== 'active') return { state: 'org_suspended', orgId, org, member, permissions: new Set() };
  if (member.status !== 'active') return { state: 'member_inactive', orgId, org, member, permissions: new Set() };
  const role = await store.get(`organizations/${orgId}/roles/${member.roleId}`);
  return { state: 'ok', orgId, org, member, role, permissions: new Set(role?.permissions || []) };
}

// Step 2 (tenant routes): the caller must be an active member of an active organization.
function tenant(store) {
  return async (req, _res, next) => {
    const ctx = await resolveContext(store, req.user.uid);
    if (ctx.state === 'none') throw new AppError(403, 'NO_ORGANIZATION', 'You do not belong to an organization.');
    if (ctx.state === 'org_suspended') throw new AppError(403, 'ORG_SUSPENDED', 'This organization is suspended.');
    if (ctx.state === 'member_inactive') throw new AppError(403, 'MEMBER_INACTIVE', 'Your account is deactivated.');
    req.ctx = ctx;
    next();
  };
}

// Step 3: the caller's role must include the permission this route needs.
function requirePermission(permission) {
  return (req, _res, next) => {
    if (!req.ctx.permissions.has(permission)) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to do this.');
    }
    next();
  };
}

// Platform staff live in their own collection, completely separate from organization users.
function platformAdmin(store, allowedRoles) {
  return async (req, _res, next) => {
    const record = await store.get(`platformAdmins/${req.user.uid}`);
    if (!record) throw new AppError(403, 'FORBIDDEN', 'Platform access required.');
    if (allowedRoles && !allowedRoles.includes(record.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Your platform role cannot do this.');
    }
    req.platform = { uid: req.user.uid, role: record.role };
    next();
  };
}

// True when `held` contains every permission in `needed` (used to block privilege escalation).
function holdsAll(held, needed) {
  return needed.every((p) => held.has(p));
}

module.exports = { authenticate, resolveContext, tenant, requirePermission, platformAdmin, holdsAll };
