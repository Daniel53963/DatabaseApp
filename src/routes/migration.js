const express = require('express');
const { z } = require('zod');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { authenticate, platformAdmin } = require('../middleware/access');
const { writePlatformAudit } = require('../audit');
const { run, formatReport } = require('../migrate/firestoreToPostgres');

const body = z.object({ commit: z.boolean().optional(), confirm: z.string().optional() }).strict();

// Owner-only (super_admin) screen for moving the data from Firestore to PostgreSQL.
// `migration` = { pool, source } is only provided while the app still runs on Firestore and DATABASE_URL is set.
module.exports = function migrationRoutes({ store, auth, migration }) {
  const router = express.Router();
  const guard = [authenticate(auth), platformAdmin(store, ['super_admin'])];
  let running = false;

  router.get('/platform/migration', ...guard, (_req, res) => {
    res.json({ available: Boolean(migration), running });
  });

  router.post('/platform/migration', ...guard, async (req, res) => {
    const { commit = false, confirm } = parse(body, req.body);
    if (!migration) throw new AppError(409, 'NOT_AVAILABLE', 'Set DATABASE_URL (and leave STORE unset) to use the data move.');
    if (commit && confirm !== 'MOVE MY DATA') throw new AppError(400, 'CONFIRM_REQUIRED', 'Type MOVE MY DATA to confirm.');
    if (running) throw new AppError(409, 'BUSY', 'A data move is already running.');
    running = true;
    const client = await migration.pool.connect();
    try {
      const report = await run({ store: migration.source, client, commit });
      await store.transaction(async (tx) => writePlatformAudit(tx, { actorUid: req.platform.uid, action: commit ? 'migration.committed' : 'migration.dry_run', meta: { ok: report.ok, committed: report.committed } }));
      res.json({ ok: report.ok, committed: report.committed, mode: report.mode, text: formatReport(report), counts: report.counts.filter((c) => c.expected || c.actual || !c.ok), issueSummary: report.issueSummary, issues: report.issues.slice(0, 200) });
    } finally { client.release(); running = false; }
  });

  return router;
};
