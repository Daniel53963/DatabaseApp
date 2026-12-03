const { randomUUID } = require('node:crypto');

// Writes one audit entry inside the same transaction as the change it describes,
// so a change can never exist without its audit trail. Never put secrets in `meta`.
function writeAudit(tx, orgId, { actorUid, action, targetType, targetId, meta }) {
  const id = randomUUID();
  tx.set(`organizations/${orgId}/auditLogs/${id}`, {
    at: new Date().toISOString(),
    actorUid,
    action,
    targetType: targetType || null,
    targetId: targetId || null,
    meta: meta || {},
  });
}

function writePlatformAudit(tx, { actorUid, action, targetId, meta }) {
  const id = randomUUID();
  tx.set(`platformAuditLogs/${id}`, {
    at: new Date().toISOString(),
    actorUid,
    action,
    targetId: targetId || null,
    meta: meta || {},
  });
}

module.exports = { writeAudit, writePlatformAudit };
