const express = require('express');
const crypto = require('node:crypto');
const { z } = require('zod');
const { AppError } = require('../errors');
const { parse } = require('../validate');
const { writeAudit, writePlatformAudit } = require('../audit');
const { MODULE_ENTITIES } = require('../moduleSchemas');
const { authenticate, tenant, requirePermission, platformAdmin } = require('../middleware/access');
const { PLANS, PAID, PERIOD_DAYS, DAY, effectivePlan, publicCatalog } = require('../plans');

const checkoutSchema = z.object({ planId: z.enum(PAID) }).strict();
const verifySchema = z.object({ reference: z.string().min(5).max(100).regex(/^[A-Za-z0-9_.-]+$/) }).strict();
const overrideSchema = z.object({ planId: z.enum(['free', ...PAID]), days: z.number().int().min(1).max(3650).optional() }).strict();

async function usageFor(store, orgId, org) {
  const records = {};
  let max = 0;
  for (const [moduleId, entities] of Object.entries(MODULE_ENTITIES)) {
    if (!(org.modules || []).includes(moduleId)) continue;
    for (const entity of Object.keys(entities)) {
      const n = await store.count(`organizations/${orgId}/rec_${moduleId}_${entity}`);
      if (n > max) max = n;
    }
  }
  records.largestType = max;
  return { members: await store.count(`organizations/${orgId}/members`), modules: (org.modules || []).length, records };
}

// Adds PERIOD_DAYS to the plan. Paying again before it ends extends it.
function extend(org, planId, days = PERIOD_DAYS, now = Date.now()) {
  const cur = effectivePlan(org, now);
  const base = cur.id === planId && cur.expiresAt ? Date.parse(cur.expiresAt) : now;
  return { id: planId, expiresAt: new Date(base + days * DAY).toISOString() };
}

module.exports = function billingRoutes({ store, auth, billing = {} }) {
  const router = express.Router();
  const base = [authenticate(auth), tenant(store)];
  const secret = billing.secretKey || '';
  const doFetch = billing.fetchImpl || fetch;
  const enabled = Boolean(secret);

  async function paystack(method, path, body) {
    const res = await doFetch(`https://api.paystack.co${path}`, {
      method,
      headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok || json.status === false) throw new AppError(502, 'PAYMENT_PROVIDER', 'The payment service could not complete that. Please try again.');
    return json.data;
  }

  // Records a successful payment exactly once. Amount and plan come from OUR saved intent, never from the caller.
  async function settle(reference, paidKobo, currency) {
    let result = null;
    await store.transaction(async (tx) => {
      const intent = await tx.get(`paymentIntents/${reference}`);
      if (!intent) throw new AppError(404, 'NOT_FOUND', 'Unknown payment.');
      if (intent.status === 'paid') { result = { already: true, orgId: intent.orgId }; return; }
      if (paidKobo !== intent.amountKobo || (currency && currency !== 'NGN')) throw new AppError(400, 'AMOUNT_MISMATCH', 'The amount paid does not match the plan price.');
      const org = await tx.get(`organizations/${intent.orgId}`);
      if (!org) throw new AppError(404, 'NOT_FOUND', 'Organization not found.');
      const plan = extend(org, intent.planId);
      tx.update(`paymentIntents/${reference}`, { status: 'paid', paidAt: new Date().toISOString() });
      tx.update(`organizations/${intent.orgId}`, { plan });
      writeAudit(tx, intent.orgId, { actorUid: intent.uid, action: 'billing.paid', targetType: 'plan', targetId: intent.planId, meta: { expiresAt: plan.expiresAt } });
      result = { orgId: intent.orgId, plan };
    });
    return result;
  }

  router.get('/billing', ...base, requirePermission('organization.read'), async (req, res) => {
    const { orgId, org } = req.ctx;
    res.json({
      current: effectivePlan(org),
      plans: publicCatalog(),
      usage: await usageFor(store, orgId, org),
      paymentsEnabled: enabled,
      enforced: Boolean(billing.enforce),
    });
  });

  router.post('/billing/checkout', ...base, requirePermission('organization.manage'), async (req, res) => {
    const { planId } = parse(checkoutSchema, req.body);
    if (!enabled) throw new AppError(503, 'PAYMENTS_OFF', 'Online payment is not switched on yet.');
    const reference = `dtx_${crypto.randomBytes(12).toString('hex')}`;
    const amountKobo = PLANS[planId].priceKobo;
    const data = await paystack('POST', '/transaction/initialize', {
      email: req.user.email, amount: amountKobo, currency: 'NGN', reference,
      callback_url: billing.callbackUrl || undefined,
      metadata: { orgId: req.ctx.orgId, planId },
    });
    await store.set(`paymentIntents/${reference}`, { orgId: req.ctx.orgId, uid: req.user.uid, planId, amountKobo, status: 'pending', createdAt: new Date().toISOString() });
    res.status(201).json({ authorizationUrl: data.authorization_url, reference });
  });

  // Called by the app after the customer returns from the payment page.
  router.post('/billing/verify', ...base, requirePermission('organization.manage'), async (req, res) => {
    const { reference } = parse(verifySchema, req.body);
    if (!enabled) throw new AppError(503, 'PAYMENTS_OFF', 'Online payment is not switched on yet.');
    const intent = await store.get(`paymentIntents/${reference}`);
    if (!intent || intent.orgId !== req.ctx.orgId) throw new AppError(404, 'NOT_FOUND', 'Unknown payment.');
    const data = await paystack('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
    if (data.status !== 'success') return res.json({ paid: false, status: data.status });
    await settle(reference, data.amount, data.currency);
    const org = await store.get(`organizations/${req.ctx.orgId}`);
    res.json({ paid: true, current: effectivePlan(org) });
  });

  // Paystack calls this itself. The signature proves it really came from Paystack.
  router.post('/billing/webhook', async (req, res) => {
    const sig = req.get('x-paystack-signature') || '';
    const want = crypto.createHmac('sha512', secret || 'x').update(req.rawBody || Buffer.alloc(0)).digest('hex');
    const ok = enabled && sig.length === want.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want));
    if (!ok) throw new AppError(401, 'BAD_SIGNATURE', 'Invalid signature.');
    const evt = req.body || {};
    if (evt.event === 'charge.success' && evt.data?.reference) {
      try { await settle(evt.data.reference, evt.data.amount, evt.data.currency); } catch (err) {
        if (!(err instanceof AppError)) throw err; // unknown or mismatched payments are ignored
      }
    }
    res.json({ received: true });
  });

  // Platform staff can set a plan by hand, for customers who pay by bank transfer.
  router.put('/platform/organizations/:orgId/plan', authenticate(auth), platformAdmin(store, ['super_admin', 'billing_admin']), async (req, res) => {
    const body = parse(overrideSchema, req.body);
    const { orgId } = req.params;
    let plan;
    await store.transaction(async (tx) => {
      const org = await tx.get(`organizations/${orgId}`);
      if (!org) throw new AppError(404, 'NOT_FOUND', 'Organization not found.');
      plan = body.planId === 'free' ? { id: 'free', expiresAt: null } : { id: body.planId, expiresAt: new Date(Date.now() + (body.days || PERIOD_DAYS) * DAY).toISOString() };
      tx.update(`organizations/${orgId}`, { plan });
      writePlatformAudit(tx, { actorUid: req.platform.uid, action: 'organization.plan_set', targetId: orgId, meta: { planId: body.planId } });
    });
    res.json({ plan });
  });

  return router;
};
