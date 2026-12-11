const express = require('express');
const { z } = require('zod');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writePlatformAudit } = require('../audit');
const { authenticate, platformAdmin } = require('../middleware/access');
const { PLANS, DAY, effectivePlan } = require('../plans');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// The last n calendar months, oldest first, as { key: '2026-12', label: 'Dec' }.
function lastMonths(n, now = new Date()) {
  const out = [];
  for (let i = n - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push({ key: d.toISOString().slice(0, 7), label: MONTHS[d.getUTCMonth()] });
  }
  return out;
}
const tally = (map) => [...map.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

const statusSchema = z.object({ status: z.enum(['active', 'suspended']) }).strict();

// Platform staff routes. They see organization names and status only, never members or records.
module.exports = function platformRoutes({ store, auth }) {
  const router = express.Router();

  router.get('/platform/organizations', authenticate(auth), platformAdmin(store), async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 100);
    const orgs = await store.list('organizations', { limit });
    res.json({ organizations: orgs.map((o) => {
      const plan = effectivePlan(o);
      return { id: o.id, name: o.name, type: o.type, status: o.status, createdAt: o.createdAt, plan: plan.id, planEnds: plan.expiresAt };
    }) });
  });

  // The owner's overview: customers, plans, income and recent platform activity. Names and counts only.
  router.get('/platform/overview', authenticate(auth), platformAdmin(store), async (req, res) => {
    const now = Date.now();
    const orgs = await store.list('organizations', { limit: 1000 });
    const byPlan = new Map();
    const byType = new Map();
    let active = 0; let suspended = 0; let paying = 0; let mrr = 0; let expiring = 0; let newWeek = 0; let lapsed = 0;
    const months = lastMonths(6);
    const signups = new Map(months.map((m) => [m.key, 0]));
    for (const o of orgs) {
      if (o.status === 'suspended') suspended += 1; else active += 1;
      const plan = effectivePlan(o, now);
      byPlan.set(PLANS[plan.id].name, (byPlan.get(PLANS[plan.id].name) || 0) + 1);
      byType.set(o.type, (byType.get(o.type) || 0) + 1);
      if (['basic', 'pro', 'premium'].includes(plan.id)) {
        paying += 1;
        mrr += PLANS[plan.id].priceKobo;
        if (Date.parse(plan.expiresAt) - now < 7 * DAY) expiring += 1;
      }
      if (plan.expired) lapsed += 1;
      if (o.createdAt) {
        if (now - Date.parse(o.createdAt) < 7 * DAY) newWeek += 1;
        const k = o.createdAt.slice(0, 7);
        if (signups.has(k)) signups.set(k, signups.get(k) + 1);
      }
    }
    const paid = await store.list('paymentIntents', { where: [['status', '==', 'paid']], limit: 1000 });
    const income = new Map(months.map((m) => [m.key, 0]));
    let incomeTotal = 0;
    for (const p of paid) {
      incomeTotal += p.amountKobo;
      const k = (p.paidAt || '').slice(0, 7);
      if (income.has(k)) income.set(k, income.get(k) + p.amountKobo);
    }
    const unfinished = await store.count('paymentIntents', [['status', '==', 'pending']]);
    const recent = await store.list('platformAuditLogs', { orderBy: ['at', 'desc'], limit: 12 });
    res.json({
      totals: {
        organizations: orgs.length, active, suspended, paying, newThisWeek: newWeek,
        onTrial: (byPlan.get('Trial') || 0), onFree: (byPlan.get('Free') || 0), lapsed, expiringSoon: expiring, unfinishedCheckouts: unfinished,
      },
      money: { mrrKobo: mrr, arpuKobo: paying ? Math.round(mrr / paying) : 0, collectedKobo: incomeTotal },
      byPlan: tally(byPlan), byType: tally(byType),
      signupsByMonth: months.map((m) => ({ label: m.label, count: signups.get(m.key) })),
      incomeByMonth: months.map((m) => ({ label: m.label, count: Math.round(income.get(m.key) / 100) })),
      recent: recent.map((r) => ({ at: r.at, action: r.action, targetId: r.targetId, meta: r.meta })),
      sampleLimited: orgs.length >= 1000,
    });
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
