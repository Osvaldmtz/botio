import 'server-only';
import Stripe from 'stripe';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/lib/supabase/admin';
import { getKalyoClient } from '@/lib/kalyo-supabase';
import { KALYO_TEAM_EMAILS } from '@/lib/team-members';
import {
  computeKalyoListPriceMrr,
  type KalyoListPriceMrrResult,
  type ManualPaymentMrrInput,
  type PsychBillingRow,
  type StripeActiveSubInput,
} from '@/lib/kalyo-mrr-core';

export type {
  KalyoListPriceMrrResult,
  ManualPaymentMrrInput,
  PsychBillingRow,
} from '@/lib/kalyo-mrr-core';
export {
  computeKalyoListPriceMrr,
  manualMonthlyUsd,
  monthlyUsdFromListPrice,
} from '@/lib/kalyo-mrr-core';

export type FetchedKalyoMrr = KalyoListPriceMrrResult & {
  available: boolean;
  error?: string;
};

const PAGE = 1000;
const CACHE_MS = 5 * 60 * 1000;

let cached: FetchedKalyoMrr | null = null;
let cacheTime = 0;

async function listAllActiveSubscriptions(stripe: Stripe): Promise<Stripe.Subscription[]> {
  const all: Stripe.Subscription[] = [];
  let startingAfter: string | undefined;
  for (;;) {
    const page = await stripe.subscriptions.list({
      status: 'active',
      limit: 100,
      expand: ['data.customer', 'data.items.data.price'],
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    });
    all.push(...page.data);
    if (!page.has_more || page.data.length === 0) break;
    startingAfter = page.data[page.data.length - 1]?.id;
  }
  return all;
}

function stripeSubsToInput(subs: Stripe.Subscription[]): StripeActiveSubInput[] {
  return subs.map((sub) => {
    const customer = sub.customer;
    const email =
      customer && typeof customer !== 'string' && !customer.deleted
        ? (customer.email ?? null)
        : null;
    const items = sub.items.data
      .map((item) => {
        const price = item.price;
        if (!price || typeof price === 'string') return null;
        return {
          unit_amount: price.unit_amount,
          interval: price.recurring?.interval ?? null,
          quantity: item.quantity ?? 1,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x != null);
    return { email, items };
  });
}

/** Paginated Kalyo psychologists read — avoids PostgREST 1000-row default cut. */
export async function fetchAllPsychBillingRows(
  kalyo: SupabaseClient = getKalyoClient(),
): Promise<PsychBillingRow[]> {
  const rows: PsychBillingRow[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await kalyo
      .from('psychologists')
      .select(
        'email, plan, subscription_status, stripe_subscription_id, is_team_member, complimentary, trial_ends_at',
      )
      .range(offset, offset + PAGE - 1);
    if (error) throw new Error(`psychologists page failed: ${error.message}`);
    const batch = (data ?? []) as PsychBillingRow[];
    rows.push(...batch);
    if (batch.length < PAGE) break;
  }
  return rows;
}

export async function fetchActiveManualPaymentRows(
  botio: SupabaseClient = createAdminClient(),
  now = new Date(),
): Promise<ManualPaymentMrrInput[]> {
  const nowIso = now.toISOString();
  const { data, error } = await botio
    .from('manual_payments')
    .select('psychologist_email, amount_usd, plan, starts_at, ends_at')
    .gt('ends_at', nowIso);
  if (error) throw new Error(`manual_payments failed: ${error.message}`);

  const out: ManualPaymentMrrInput[] = [];
  for (const row of data ?? []) {
    const email = (row.psychologist_email as string | null)?.trim().toLowerCase() ?? '';
    if (!email) continue;
    out.push({
      email,
      amount_usd: Number(row.amount_usd ?? 0),
      plan: String(row.plan ?? ''),
      starts_at: String(row.starts_at),
      ends_at: String(row.ends_at),
    });
  }
  return out;
}

export async function fetchKalyoListPriceMrr(options?: {
  now?: Date;
}): Promise<FetchedKalyoMrr> {
  const secret = process.env.STRIPE_SECRET_KEY?.trim();
  if (!secret) {
    return {
      available: false,
      mrr_usd: 0,
      stripe_mrr_usd: 0,
      manual_mrr_usd: 0,
      active_subscriptions: 0,
      stripe_active: 0,
      manual_active_only: 0,
      plan_pro: 0,
      plan_max: 0,
      plan_ultra: 0,
      plan_clinic: 0,
      trialing: 0,
      past_due: 0,
      excluded_team_or_complimentary: 0,
      error: 'STRIPE_SECRET_KEY not configured',
    };
  }

  try {
    const stripe = new Stripe(secret, { apiVersion: '2025-02-24.acacia' });
    const now = options?.now ?? new Date();
    const [subs, psychologists, manuals] = await Promise.all([
      listAllActiveSubscriptions(stripe),
      fetchAllPsychBillingRows(),
      fetchActiveManualPaymentRows(createAdminClient(), now),
    ]);

    const computed = computeKalyoListPriceMrr({
      stripeSubs: stripeSubsToInput(subs),
      psychologists,
      manuals,
      teamEmails: KALYO_TEAM_EMAILS,
      now,
    });

    return { available: true, ...computed };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[kalyo-mrr] failed', error);
    return {
      available: false,
      mrr_usd: 0,
      stripe_mrr_usd: 0,
      manual_mrr_usd: 0,
      active_subscriptions: 0,
      stripe_active: 0,
      manual_active_only: 0,
      plan_pro: 0,
      plan_max: 0,
      plan_ultra: 0,
      plan_clinic: 0,
      trialing: 0,
      past_due: 0,
      excluded_team_or_complimentary: 0,
      error: message,
    };
  }
}

export async function getKalyoListPriceMrrCached(): Promise<FetchedKalyoMrr> {
  if (Date.now() - cacheTime < CACHE_MS && cached) return cached;
  cached = await fetchKalyoListPriceMrr();
  cacheTime = Date.now();
  return cached;
}
