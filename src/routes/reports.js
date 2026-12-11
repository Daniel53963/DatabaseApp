const express = require('express');
const { MODULE_ENTITIES } = require('../moduleSchemas');
const { MODULES } = require('../permissions');
const { authenticate, tenant, requirePermission } = require('../middleware/access');

const SAMPLE = 500;      // most records read per record type to draw charts and add up totals
const TOP = 8;           // chart items shown before the rest are grouped as "Other"
const TTL_MS = 60 * 1000;

// Reports are saved for a minute per organization so that opening the dashboard repeatedly does
// not re-read the database each time. Any record change clears that organization's saved copy.
// Saved copies are kept per database object, so two databases (or two tests) never share them.
const caches = new WeakMap();
const cacheFor = (store) => { if (!caches.has(store)) caches.set(store, new Map()); return caches.get(store); };

async function build(store, orgId, enabled) {
  const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString();
  const modules = [];
  for (const moduleId of enabled) {
    if (!Object.hasOwn(MODULE_ENTITIES, moduleId)) continue;
    const entities = [];
    for (const [entityId, def] of Object.entries(MODULE_ENTITIES[moduleId])) {
      const collection = `organizations/${orgId}/rec_${moduleId}_${entityId}`;
      const total = await store.count(collection);
      // New records in the last 7 days. If this lookup ever fails the rest of the report still works.
      const recent = total > 0 ? await store.count(collection, [['createdAt', '>=', weekAgo]]).catch(() => null) : 0;
      const needsRows = total > 0 && ((def.groupBy && def.groupBy.length) || def.sum);
      const rows = needsRows ? await store.list(collection, { orderBy: ['createdAt', 'desc'], limit: SAMPLE }) : [];
      const groups = (def.groupBy || []).map((key) => {
        const field = def.fields.find((x) => x.key === key);
        const tally = new Map();
        for (const r of rows) {
          const label = String(r[key] ?? '').trim() || 'Not set';
          tally.set(label, (tally.get(label) || 0) + 1);
        }
        const sorted = [...tally.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
        const items = sorted.slice(0, TOP).map(([label, count]) => ({ label, count }));
        const rest = sorted.slice(TOP).reduce((n, [, c]) => n + c, 0);
        if (rest) items.push({ label: 'Other', count: rest });
        return { key, label: field.label, items };
      }).filter((g) => g.items.length && !(g.items.length === 1 && g.items[0].label === 'Not set')); // a chart of only "Not set" says nothing
      let sum = null;
      if (def.sum) sum = { label: def.sum.label, value: rows.reduce((n, r) => n + (Number(r[def.sum.key]) || 0), 0) };
      entities.push({ id: entityId, label: def.label, plural: def.plural, total, recent, sum, groups, sampled: needsRows && total > SAMPLE ? SAMPLE : null });
    }
    modules.push({ id: moduleId, name: MODULES[moduleId].name, entities });
  }
  return { generatedAt: new Date().toISOString(), modules };
}

const { effectivePlan, limitsFor } = require('../plans');

function reportRoutes({ store, auth, billing = {} }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];

  // Totals and chart data for every module the organization has switched on.
  router.get('/reports/overview', ...base, requirePermission('records.read'), async (req, res) => {
    const { orgId, org } = req.ctx;
    const enabled = [...(org.modules || [])].sort();
    const key = enabled.join(',');
    const cache = cacheFor(store);
    const hit = cache.get(orgId);
    let data;
    if (hit && hit.key === key && Date.now() - hit.at < TTL_MS) data = hit.data;
    else {
      data = await build(store, orgId, enabled);
      cache.set(orgId, { key, at: Date.now(), data });
    }
    // Plans without charts still get totals.
    if (billing.enforce && !limitsFor(effectivePlan(org).id).charts) {
      data = { ...data, chartsLocked: true, modules: data.modules.map((m) => ({ ...m, entities: m.entities.map((e) => ({ ...e, groups: [] })) })) };
    }
    res.json(data);
  });

  return router;
}

module.exports = reportRoutes;
module.exports.invalidate = (store, orgId) => cacheFor(store).delete(orgId);
