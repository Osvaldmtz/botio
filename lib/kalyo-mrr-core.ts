/**
 * Pure Kalyo list-price MRR math — shared source of truth.
 * No Stripe/DB I/O. Coupons are intentionally ignored (list price).
 */

export type PsychBillingRow = {
  email: string | null;
  plan: string | null;
  subscription_status: string | null;
  stripe_subscription_id: string | null;
  is_team_member: boolean | null;
  complimentary: boolean | null;
  trial_ends_at: string | null;
};

export type StripeListPriceItem = {
  unit_amount: number | null;
  interval: 'day' | 'week' | 'month' | 'year' | string | null;
  quantity?: number | null;
};

export type StripeActiveSubInput = {
  email: string | null;
  items: StripeListPriceItem[];
};

export type ManualPaymentMrrInput = {
  email: string;
  amount_usd: number;
  plan: string;
  starts_at: string;
  ends_at: string;
};

export type KalyoListPriceMrrResult = {
  mrr_usd: number;
  stripe_mrr_usd: number;
  manual_mrr_usd: number;
  active_subscriptions: number;
  stripe_active: number;
  manual_active_only: number;
  plan_pro: number;
  plan_max: number;
  plan_ultra: number;
  plan_clinic: number;
  trialing: number;
  past_due: number;
  excluded_team_or_complimentary: number;
};

const EXCLUDED_TRIAL_STATUSES = new Set(['active', 'canceled', 'inactive']);

export function normalizeEmail(email: string | null | undefined): string {
  return (email ?? '').trim().toLowerCase();
}

export function monthlyUsdFromListPrice(
  price: { unit_amount: number | null; interval: string | null },
  quantity: number | null | undefined,
): number {
  const unit = (price.unit_amount ?? 0) / 100;
  const qty = quantity || 1;
  const interval = price.interval;
  if (interval === 'year') return (unit / 12) * qty;
  if (interval === 'week') return unit * 4.33 * qty;
  if (interval === 'day') return unit * 30 * qty;
  return unit * qty;
}

/**
 * Prorratea un pago manual a MRR mensual por duración real del periodo.
 * - ≥300 días → anual (amount / 12)
 * - 20–45 días → mensual (amount completo)
 * - resto → amount / (días / 30.4375)
 */
export function manualMonthlyUsd(
  amountUsd: number,
  startsAt: string,
  endsAt: string,
): number {
  const days =
    (new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 86_400_000;
  if (!Number.isFinite(days) || days <= 0) return 0;
  if (days >= 300) return Math.round((amountUsd / 12) * 100) / 100;
  if (days >= 20 && days <= 45) return Math.round(amountUsd * 100) / 100;
  const months = Math.max(days / 30.4375, 1 / 30);
  return Math.round((amountUsd / months) * 100) / 100;
}

export function isExcludedFromMrr(
  row: {
    email?: string | null;
    is_team_member?: boolean | null;
    complimentary?: boolean | null;
  },
  teamEmails: ReadonlySet<string>,
): boolean {
  if (row.is_team_member === true) return true;
  if (row.complimentary === true) return true;
  const email = normalizeEmail(row.email);
  if (email && teamEmails.has(email)) return true;
  return false;
}

function isActiveTrial(row: PsychBillingRow, now: Date): boolean {
  const status = row.subscription_status ?? '';
  if (EXCLUDED_TRIAL_STATUSES.has(status)) return false;
  if (!row.trial_ends_at) return false;
  return new Date(row.trial_ends_at).getTime() > now.getTime();
}

function bumpPlan(
  plan: string | null | undefined,
  counters: {
    plan_pro: number;
    plan_max: number;
    plan_ultra: number;
    plan_clinic: number;
  },
): void {
  if (plan === 'starter') counters.plan_pro += 1;
  else if (plan === 'professional') counters.plan_max += 1;
  else if (plan === 'ultra') counters.plan_ultra += 1;
  else if (plan === 'clinic') counters.plan_clinic += 1;
}

export function computeKalyoListPriceMrr(input: {
  stripeSubs: StripeActiveSubInput[];
  psychologists: PsychBillingRow[];
  manuals: ManualPaymentMrrInput[];
  teamEmails: readonly string[];
  now?: Date;
}): KalyoListPriceMrrResult {
  const now = input.now ?? new Date();
  const teamEmails = new Set(
    input.teamEmails.map((e) => normalizeEmail(e)).filter(Boolean),
  );

  const psychByEmail = new Map<string, PsychBillingRow>();
  for (const row of input.psychologists) {
    const email = normalizeEmail(row.email);
    if (email) psychByEmail.set(email, row);
  }

  let stripe_mrr_usd = 0;
  let stripe_active = 0;
  let excluded_team_or_complimentary = 0;
  const countedEmails = new Set<string>();
  const counters = { plan_pro: 0, plan_max: 0, plan_ultra: 0, plan_clinic: 0 };

  for (const sub of input.stripeSubs) {
    const email = normalizeEmail(sub.email);
    const psych = email ? psychByEmail.get(email) : undefined;
    if (
      isExcludedFromMrr(
        {
          email,
          is_team_member: psych?.is_team_member,
          complimentary: psych?.complimentary,
        },
        teamEmails,
      )
    ) {
      excluded_team_or_complimentary += 1;
      continue;
    }

    let subMrr = 0;
    for (const item of sub.items) {
      subMrr += monthlyUsdFromListPrice(item, item.quantity ?? 1);
    }
    stripe_mrr_usd += subMrr;
    stripe_active += 1;
    if (email) countedEmails.add(email);
    bumpPlan(psych?.plan ?? null, counters);
  }

  let manual_mrr_usd = 0;
  let manual_active_only = 0;
  const seenManual = new Set<string>();

  for (const payment of input.manuals) {
    const email = normalizeEmail(payment.email);
    if (!email || seenManual.has(email)) continue;
    seenManual.add(email);

    const starts = new Date(payment.starts_at).getTime();
    const ends = new Date(payment.ends_at).getTime();
    if (!(ends > now.getTime() && starts <= now.getTime())) continue;

    const psych = psychByEmail.get(email);
    if (
      isExcludedFromMrr(
        {
          email,
          is_team_member: psych?.is_team_member,
          complimentary: psych?.complimentary,
        },
        teamEmails,
      )
    ) {
      excluded_team_or_complimentary += 1;
      continue;
    }

    if (countedEmails.has(email)) continue;

    const monthly = manualMonthlyUsd(
      Number(payment.amount_usd ?? 0),
      payment.starts_at,
      payment.ends_at,
    );
    manual_mrr_usd += monthly;
    manual_active_only += 1;
    countedEmails.add(email);
    bumpPlan(payment.plan ?? psych?.plan ?? null, counters);
  }

  let trialing = 0;
  let past_due = 0;
  for (const row of input.psychologists) {
    if (isExcludedFromMrr(row, teamEmails)) continue;
    if (isActiveTrial(row, now)) {
      trialing += 1;
      continue;
    }
    if (row.subscription_status === 'past_due') past_due += 1;
  }

  return {
    mrr_usd: Math.round((stripe_mrr_usd + manual_mrr_usd) * 100) / 100,
    stripe_mrr_usd: Math.round(stripe_mrr_usd * 100) / 100,
    manual_mrr_usd: Math.round(manual_mrr_usd * 100) / 100,
    active_subscriptions: stripe_active + manual_active_only,
    stripe_active,
    manual_active_only,
    ...counters,
    trialing,
    past_due,
    excluded_team_or_complimentary,
  };
}
