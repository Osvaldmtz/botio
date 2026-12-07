import 'server-only';
import { NextResponse } from 'next/server';
import { getKalyoListPriceMrrCached } from '@/lib/kalyo-mrr';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function authorize(request: Request): boolean {
  const secret = process.env.CRON_SECRET ?? process.env.BOTIO_WEBHOOK_SECRET;
  if (!secret) return false;
  return request.headers.get('authorization') === `Bearer ${secret}`;
}

/**
 * Shared list-price MRR for Kalyo consumers (Kaly voice, ops).
 * Auth: Bearer CRON_SECRET or BOTIO_WEBHOOK_SECRET.
 */
export async function GET(request: Request) {
  if (!authorize(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const mrr = await getKalyoListPriceMrrCached();
    if (!mrr.available) {
      return NextResponse.json(
        { error: mrr.error ?? 'MRR unavailable', available: false },
        { status: 503 },
      );
    }
    return NextResponse.json({
      available: true,
      mrr_usd: mrr.mrr_usd,
      stripe_mrr_usd: mrr.stripe_mrr_usd,
      manual_mrr_usd: mrr.manual_mrr_usd,
      active_subscriptions: mrr.active_subscriptions,
      stripe_active: mrr.stripe_active,
      manual_active_only: mrr.manual_active_only,
      past_due: mrr.past_due,
      active_trials: mrr.trialing,
      breakdown: {
        pro_count: mrr.plan_pro,
        max_count: mrr.plan_max,
        ultra_count: mrr.plan_ultra,
        clinic_count: mrr.plan_clinic,
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[internal/kalyo/mrr] failed', error);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
