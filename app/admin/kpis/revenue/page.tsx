import 'server-only';
import { isAdmin } from '@/lib/admin-auth';
import { LoginForm } from '@/components/admin/login-form';
import { createAdminClient } from '@/lib/supabase/admin';
import { getKalyoMetricsHistory, getLatestKalyoMetrics } from '@/lib/kpi-queries';
import { getMRRCached } from '@/lib/stripe-mrr';
import { getManualOnlySubscriberStats } from '@/lib/manual-payments';
import { getKalyoListPriceMrrCached } from '@/lib/kalyo-mrr';
import { RevenueKpiDashboard } from './components/revenue-kpi-dashboard';

export const dynamic = 'force-dynamic';

export default async function RevenueKpisPage() {
  if (!isAdmin()) return <LoginForm />;
  const botio = createAdminClient();
  const [latest, history, stripeMrr, manualStats, listPrice] = await Promise.all([
    getLatestKalyoMetrics(),
    getKalyoMetricsHistory(90),
    getMRRCached(),
    getManualOnlySubscriberStats(botio),
    getKalyoListPriceMrrCached(),
  ]);
  const stripeMrrUsd = listPrice.available ? listPrice.stripe_mrr_usd : null;
  const manualMrrUsd = listPrice.available ? listPrice.manual_mrr_usd : manualStats.manual_mrr_usd;
  const totalMrr = listPrice.available ? listPrice.mrr_usd : null;
  const totalActiveSubscribers = listPrice.available ? listPrice.active_subscriptions : null;
  const totalNewSubsThisMonth = stripeMrr.available
    ? stripeMrr.new_subs_this_month + manualStats.new_this_month
    : manualStats.new_this_month;

  // Align today's stored point with live SSOT without rewriting past history.
  const today = new Date().toISOString().slice(0, 10);
  const latestAligned =
    latest && totalMrr != null
      ? {
          ...latest,
          mrr: totalMrr,
          active_subscribers: totalActiveSubscribers ?? latest.active_subscribers,
          plan_pro: listPrice.available ? listPrice.plan_pro : latest.plan_pro,
          plan_max: listPrice.available ? listPrice.plan_max : latest.plan_max,
          trialing: listPrice.available ? listPrice.trialing : latest.trialing,
        }
      : latest;
  const historyAligned = history.map((row) =>
    row.date === today && totalMrr != null
      ? {
          ...row,
          mrr: totalMrr,
          active_subscribers: totalActiveSubscribers ?? row.active_subscribers,
          plan_pro: listPrice.available ? listPrice.plan_pro : row.plan_pro,
          plan_max: listPrice.available ? listPrice.plan_max : row.plan_max,
          trialing: listPrice.available ? listPrice.trialing : row.trialing,
        }
      : row,
  );

  return (
    <RevenueKpiDashboard
      latest={latestAligned}
      history={historyAligned}
      stripeActiveSubscribers={listPrice.available ? listPrice.stripe_active : null}
      stripeMrr={stripeMrrUsd}
      manualMrr={manualMrrUsd}
      totalMrr={totalMrr}
      totalActiveSubscribers={totalActiveSubscribers}
      manualActiveOnly={listPrice.available ? listPrice.manual_active_only : manualStats.active_count}
      totalNewSubsThisMonth={totalNewSubsThisMonth}
    />
  );
}
