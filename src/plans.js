// Plans and limits. Edit the numbers and prices here; nothing else needs to change.
// Prices are in kobo (1 naira = 100 kobo). `null` means unlimited.
const TRIAL_DAYS = 14;
const PERIOD_DAYS = 30;

const PLANS = {
  free:    { name: 'Free',    priceKobo: 0,        members: 3,    modules: 1,    records: 200,  charts: false, exports: false },
  trial:   { name: 'Trial',   priceKobo: 0,        members: 10,   modules: 5,    records: 1000, charts: true,  exports: true },
  basic:   { name: 'Basic',   priceKobo: 500000,   members: 10,   modules: 2,    records: 1000, charts: false, exports: false },
  pro:     { name: 'Pro',     priceKobo: 1500000,  members: 50,   modules: 5,    records: 10000, charts: true, exports: true },
  premium: { name: 'Premium', priceKobo: 4000000,  members: null, modules: null, records: null, charts: true,  exports: true },
};
const PAID = ['basic', 'pro', 'premium'];
const DAY = 86400000;

// Which plan applies right now. Organizations that never picked one start on a trial.
// When a trial or paid period ends the organization falls back to Free. Data is never deleted.
function effectivePlan(org, now = Date.now()) {
  const p = org.plan;
  if (p && p.id !== 'trial' && p.expiresAt && Date.parse(p.expiresAt) > now) return { id: p.id, expiresAt: p.expiresAt, expired: false };
  if (p && p.id !== 'trial') return { id: 'free', expiresAt: null, expired: true, was: p.id };
  const ends = p?.expiresAt ? Date.parse(p.expiresAt) : Date.parse(org.createdAt || new Date(now).toISOString()) + TRIAL_DAYS * DAY;
  if (ends > now) return { id: 'trial', expiresAt: new Date(ends).toISOString(), expired: false };
  return { id: 'free', expiresAt: null, expired: true, was: 'trial' };
}

const limitsFor = (planId) => PLANS[planId];

function publicCatalog() {
  return Object.entries(PLANS).map(([id, p]) => ({ id, ...p }));
}

// Throws when adding one more of `kind` would pass the plan limit. No-op when enforcement is off.
async function assertWithin(AppError, { enforce, org, kind, current }) {
  if (!enforce) return;
  const plan = effectivePlan(org);
  const limit = limitsFor(plan.id)[kind];
  if (limit !== null && current >= limit) {
    throw new AppError(402, 'PLAN_LIMIT', `Your ${PLANS[plan.id].name} plan allows ${limit} ${kind}. Upgrade your plan to add more.`, { plan: plan.id, kind, limit });
  }
}

module.exports = { PLANS, PAID, TRIAL_DAYS, PERIOD_DAYS, DAY, effectivePlan, limitsFor, publicCatalog, assertWithin };
