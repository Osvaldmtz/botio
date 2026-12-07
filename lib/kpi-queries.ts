import 'server-only';
import { format, subDays } from 'date-fns';
import { createAdminClient } from '@/lib/supabase/admin';
import type { KalyoMetricRow, TwilioMetricRow } from '@/lib/kpi/types';
import {
  fetchMetaAds,
  fetchMetaAdsDaily,
  fetchMetaPixelEventStats,
  fetchInstagramFollowerCount,
  fetchInstagramInsights,
  fetchInstagramMedia,
} from '@/lib/meta-api';
import { fetchCtaEventsPageSummary } from '@/lib/cta-events-queries';
import { emptyCtaCounts } from '@/lib/cta-events-utils';
import {
  getAppMetrics,
  getChannelBreakdown,
  getLandingMetrics,
  getTopPages,
  summarizeGA4Metrics,
} from '@/lib/ga4-api';
import { getClarityMetrics } from '@/lib/clarity-api';
import { getSearchConsoleMetrics } from '@/lib/search-console-api';
import type { KpiInsightsData } from '@/lib/kpi/insights-types';
import type {
  ExecutiveSummaryData,
  InstagramPageData,
  AdsPageData,
  WebPageData,
  LandingCtasPageData,
} from '@/lib/kpi/utils';
import { aggregateTwilio } from '@/lib/kpi/utils';
import { getMRRCached } from '@/lib/stripe-mrr';
import { getManualOnlySubscriberStats } from '@/lib/manual-payments';
import { getKalyoListPriceMrrCached } from '@/lib/kalyo-mrr';
import { fetchOperationalMetrics, emptyOperationalMetrics } from '@/lib/kpi/operational-metrics';
import {
  emptyKpiSeoDetail,
  fetchKpiChannelCompare,
  fetchKpiSeoDetail,
} from '@/lib/kpi/insights-enrichment';
import {
  emptyKpiSeoIntelligence,
  fetchSeoIntelligenceData,
} from '@/lib/kpi/insights-seo-intelligence';
import { fetchSofiaSalesMetrics } from '@/lib/sofia-sales-metrics';

export type { ExecutiveSummaryData, InstagramPageData, AdsPageData, WebPageData, LandingCtasPageData } from '@/lib/kpi/utils';
export type { SofiaSalesMetrics } from '@/lib/sofia-sales-metrics';
export { aggregateTwilio } from '@/lib/kpi/utils';

export async function getLatestKalyoMetrics(): Promise<KalyoMetricRow | null> {
  const supabase = createAdminClient();
  const { data } = await supabase
    .from('kalyo_metrics')
    .select('*')
    .order('date', { ascending: false })
    .limit(1)
    .maybeSingle();
  return data as KalyoMetricRow | null;
}

export async function getKalyoMetricsHistory(days: number): Promise<KalyoMetricRow[]> {
  const since = format(subDays(new Date(), days), 'yyyy-MM-dd');
  const supabase = createAdminClient();
  const { data } = await supabase
    .from('kalyo_metrics')
    .select('*')
    .gte('date', since)
    .order('date', { ascending: true });
  return (data ?? []) as KalyoMetricRow[];
}

export async function getTwilioMetrics(days: number): Promise<TwilioMetricRow[]> {
  const since = format(subDays(new Date(), days), 'yyyy-MM-dd');
  const supabase = createAdminClient();
  const { data } = await supabase
    .from('twilio_metrics')
    .select('*')
    .gte('date', since)
    .order('date', { ascending: true });
  return (data ?? []) as TwilioMetricRow[];
}

async function safeFetch<T>(
  label: string,
  fn: () => Promise<T>,
): Promise<{ label: string; data: T | null; error: string | null }> {
  try {
    const data = await fn();
    return { label, data, error: null };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[kpi] ${label} failed`, err);
    return { label, data: null, error: message };
  }
}

export async function fetchExecutiveSummary(): Promise<ExecutiveSummaryData> {
  const botio = createAdminClient();
  const [
    kalyoLatest,
    kalyoHistory,
    twilio,
    igInsights,
    metaToday,
    landing,
    stripeMrr,
    manualStats,
    listPrice,
  ] = await Promise.all([
    getLatestKalyoMetrics(),
    getKalyoMetricsHistory(30),
    getTwilioMetrics(30),
    safeFetch('instagram_reach', () => fetchInstagramInsights(undefined, 'last_30d')),
    safeFetch('meta_spend_today', () => fetchMetaAds('today')),
    safeFetch('ga4_landing', () => getLandingMetrics(30)),
    getMRRCached(),
    safeFetch('manual_mrr', () => getManualOnlySubscriberStats(botio)),
    getKalyoListPriceMrrCached(),
  ]);

  const errors: Record<string, string> = {};
  if (igInsights.error) errors.instagram = igInsights.error;
  if (metaToday.error) errors.meta = metaToday.error;
  if (landing.error) errors.ga4 = landing.error;
  if (stripeMrr.error) errors.stripe = stripeMrr.error;
  if (listPrice.error) {
    errors.stripe = errors.stripe ? `${errors.stripe}; ${listPrice.error}` : listPrice.error;
  }
  if (manualStats.error) errors.manual_payments = manualStats.error;

  const igReach7d = (igInsights.data ?? []).slice(-7).reduce((sum, p) => sum + p.reach, 0);
  const metaSpendToday = (metaToday.data ?? []).reduce(
    (sum, row) => sum + Number(row.spend || 0),
    0,
  );
  const landingDaily = landing.data ?? [];
  const landingSessions30d = landingDaily.reduce((sum, d) => sum + d.sessions, 0);

  const sofiaSales = await fetchSofiaSalesMetrics(kalyoLatest, kalyoHistory);

  const stripeMrrUsd = listPrice.available ? listPrice.stripe_mrr_usd : null;
  const manualMrrUsd = listPrice.available
    ? listPrice.manual_mrr_usd
    : (manualStats.data?.manual_mrr_usd ?? null);
  const totalMrr = listPrice.available ? listPrice.mrr_usd : null;

  const manualActiveOnly = listPrice.available
    ? listPrice.manual_active_only
    : (manualStats.data?.active_count ?? null);
  const totalActiveSubscribers = listPrice.available ? listPrice.active_subscriptions : null;
  const totalNewSubsThisMonth = stripeMrr.available
    ? stripeMrr.new_subs_this_month + (manualStats.data?.new_this_month ?? 0)
    : (manualStats.data?.new_this_month ?? null);

  const today = new Date().toISOString().slice(0, 10);
  const kalyoAligned =
    kalyoLatest && totalMrr != null
      ? {
          ...kalyoLatest,
          mrr: totalMrr,
          active_subscribers: totalActiveSubscribers ?? kalyoLatest.active_subscribers,
          plan_pro: listPrice.available ? listPrice.plan_pro : kalyoLatest.plan_pro,
          plan_max: listPrice.available ? listPrice.plan_max : kalyoLatest.plan_max,
          trialing: listPrice.available ? listPrice.trialing : kalyoLatest.trialing,
        }
      : kalyoLatest;
  const kalyoHistoryAligned = kalyoHistory.map((row) =>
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

  return {
    kalyo: kalyoAligned,
    kalyoHistory: kalyoHistoryAligned,
    twilio,
    igReach7d: igInsights.data ? igReach7d : null,
    igReachDaily: igInsights.data ?? [],
    metaSpendToday: metaToday.data ? metaSpendToday : null,
    landingSessions30d: landing.data ? landingSessions30d : null,
    landingDaily,
    stripeActiveSubscribers: listPrice.available ? listPrice.stripe_active : null,
    stripeMrr: stripeMrrUsd,
    manualMrr: manualMrrUsd,
    totalMrr,
    totalActiveSubscribers,
    manualActiveOnly,
    totalNewSubsThisMonth,
    sofiaSales,
    errors,
  };
}

export async function fetchInstagramPageData(): Promise<InstagramPageData> {
  const [followers, insights, media] = await Promise.all([
    safeFetch('ig_followers', () => fetchInstagramFollowerCount()),
    safeFetch('ig_insights', () => fetchInstagramInsights(undefined, 'last_30d')),
    safeFetch('ig_media', () => fetchInstagramMedia()),
  ]);

  const error = followers.error ?? insights.error ?? media.error ?? null;
  return {
    followers: followers.data,
    insights: insights.data ?? [],
    media: media.data ?? [],
    error,
  };
}

export async function fetchAdsPageData(): Promise<AdsPageData> {
  const [summary, daily] = await Promise.all([
    safeFetch('meta_ads_30d', () => fetchMetaAds('last_30d')),
    safeFetch('meta_ads_daily', () => fetchMetaAdsDaily('last_30d')),
  ]);
  const error = summary.error ?? daily.error ?? null;
  return { summary: summary.data ?? [], daily: daily.data ?? [], error };
}

export async function fetchKpiInsightsData(): Promise<KpiInsightsData> {
  const [kalyo, twilioRows, igFollowers, igInsights, metaAds, landing, app, clarity, searchConsole] =
    await Promise.all([
      getLatestKalyoMetrics(),
      getTwilioMetrics(30),
      safeFetch('ig_followers', () => fetchInstagramFollowerCount()),
      safeFetch('ig_insights', () => fetchInstagramInsights(undefined, 'last_30d')),
      safeFetch('meta_ads_30d', () => fetchMetaAds('last_30d')),
      safeFetch('ga4_landing', () => getLandingMetrics(30)),
      safeFetch('ga4_app', () => getAppMetrics(20)),
      safeFetch('clarity', () => getClarityMetrics(3)),
      safeFetch('search_console', () => getSearchConsoleMetrics()),
    ]);

  const twilio = aggregateTwilio(twilioRows);
  const deliveryRate =
    twilio.total_sent > 0 ? (twilio.delivered / twilio.total_sent) * 100 : 0;

  const insights = igInsights.data ?? [];
  const reach7d = insights.slice(-7).reduce((sum, p) => sum + p.reach, 0);
  const impressions7d = insights.slice(-7).reduce((sum, p) => sum + p.impressions, 0);
  const engagement7d = insights.slice(-7).reduce((sum, p) => sum + p.accounts_engaged, 0);
  const engagementRate = reach7d > 0 ? (engagement7d / reach7d) * 100 : 0;

  const adsRows = metaAds.data ?? [];
  const spend = adsRows.reduce((sum, row) => sum + Number(row.spend || 0), 0);
  const adImpressions = adsRows.reduce((sum, row) => sum + Number(row.impressions || 0), 0);
  const clicks = adsRows.reduce((sum, row) => sum + Number(row.clicks || 0), 0);
  const ctr = adImpressions > 0 ? (clicks / adImpressions) * 100 : 0;

  const landingSummary = summarizeGA4Metrics(landing.data ?? []);
  const appSummary = summarizeGA4Metrics(app.data ?? []);

  let operational = emptyOperationalMetrics();
  try {
    operational = await fetchOperationalMetrics(kalyo, await getKalyoMetricsHistory(30));
  } catch (error) {
    console.error('[kpi] fetchOperationalMetrics failed — using empty operational metrics', error);
  }

  let seoDetail = emptyKpiSeoDetail();
  try {
    seoDetail = await fetchKpiSeoDetail();
  } catch (error) {
    console.error('[kpi] fetchKpiSeoDetail failed — using empty SEO detail', error);
  }

  let channelCompare = null;
  try {
    channelCompare = await fetchKpiChannelCompare();
  } catch (error) {
    console.error('[kpi] fetchKpiChannelCompare failed', error);
  }

  let seoIntelligence = emptyKpiSeoIntelligence();
  try {
    seoIntelligence = await fetchSeoIntelligenceData();
  } catch (error) {
    console.error('[kpi] fetchSeoIntelligenceData failed — using empty SEO intelligence', error);
  }

  return {
    kalyo: {
      mrr: kalyo?.mrr ?? null,
      active_subscribers: kalyo?.active_subscribers ?? null,
      trialing: kalyo?.trialing ?? null,
      plan_pro: kalyo?.plan_pro ?? null,
      plan_max: kalyo?.plan_max ?? null,
      churned_30d: kalyo?.churned_30d ?? null,
      churn_rate: kalyo?.churn_rate ?? null,
      ltv_avg: kalyo?.ltv_avg ?? null,
      ltv_cac_ratio: kalyo?.ltv_cac_ratio ?? null,
      ltv_cac_ratio_alltime: kalyo?.ltv_cac_ratio_alltime ?? null,
      cac_usd: kalyo?.cac_usd ?? null,
      cac_usd_alltime: kalyo?.cac_usd_alltime ?? null,
      new_subscribers_30d: kalyo?.new_subscribers_30d ?? null,
      total_paying_customers: kalyo?.total_paying_customers ?? null,
    },
    twilio: {
      total_sent: twilio.total_sent,
      delivered: twilio.delivered,
      failed: twilio.failed,
      delivery_rate: deliveryRate,
      total_cost_usd: twilio.total_cost_usd,
    },
    instagram: {
      followers: igFollowers.data,
      reach_7d: reach7d,
      impressions_7d: impressions7d,
      engagement_7d: engagement7d,
      engagement_rate: engagementRate,
    },
    metaAds: {
      spend,
      impressions: adImpressions,
      clicks,
      ctr,
      currency: 'MXN',
    },
    ga4Landing: {
      users: landingSummary.users,
      sessions: landingSummary.sessions,
      engagement_rate: landingSummary.engagementRate,
      bounce_rate: landingSummary.bounceRate,
    },
    ga4App: {
      users: appSummary.users,
      sessions: appSummary.sessions,
      engagement_rate: appSummary.engagementRate,
      avg_duration_min: appSummary.avgDuration / 60,
    },
    clarity: clarity.data
      ? {
          realSessions: clarity.data.realSessions,
          botSessions: clarity.data.botSessions,
          botRate: clarity.data.botRate,
          scrollDepth: clarity.data.scrollDepth,
          activeTimeSec: clarity.data.activeTimeSec,
          quickBacks: clarity.data.quickBacks,
          rageClicks: clarity.data.rageClicks,
          deadClicks: clarity.data.deadClicks,
        }
      : null,
    searchConsole:
      searchConsole.data?.totals && !searchConsole.data.empty
        ? {
            clicks: searchConsole.data.totals.clicks,
            impressions: searchConsole.data.totals.impressions,
            avgCtr: searchConsole.data.totals.avgCtr,
            avgPosition: searchConsole.data.totals.avgPosition,
            topKeyword: searchConsole.data.keywords[0]?.query ?? 'N/D',
            topKeywordClicks: searchConsole.data.keywords[0]?.clicks ?? 0,
            topPage: searchConsole.data.pages[0]?.page ?? 'N/D',
            topPageClicks: searchConsole.data.pages[0]?.clicks ?? 0,
          }
        : null,
    searchConsoleEmpty: searchConsole.data?.empty === true,
    seoDetail,
    seoIntelligence,
    channelCompare,
    operational,
    fetchedAt: new Date().toISOString(),
  };
}

export async function fetchWebPageData(): Promise<WebPageData> {
  const landingId = process.env.GA4_LANDING_PROPERTY_ID ?? '531207061';
  const appId = process.env.GA4_APP_PROPERTY_ID ?? '539858946';

  const [landing, app, landingPages, appPages, landingChannels, clarity] = await Promise.all([
    safeFetch('ga4_landing', () => getLandingMetrics(30)),
    safeFetch('ga4_app', () => getAppMetrics(30)),
    safeFetch('ga4_landing_pages', () => getTopPages(landingId, 30)),
    safeFetch('ga4_app_pages', () => getTopPages(appId, 30)),
    safeFetch('ga4_landing_channels', () => getChannelBreakdown(landingId, 30)),
    safeFetch('clarity', () => getClarityMetrics(3)),
  ]);

  const landingRows = landing.data ?? [];
  const appRows = app.data ?? [];
  const error =
    landing.error ??
    app.error ??
    landingPages.error ??
    appPages.error ??
    landingChannels.error ??
    null;

  return {
    landing: landingRows,
    app: appRows,
    landingSummary: summarizeGA4Metrics(landingRows),
    appSummary: summarizeGA4Metrics(appRows),
    landingPages: landingPages.data ?? [],
    appPages: appPages.data ?? [],
    landingChannels: landingChannels.data ?? [],
    clarity: clarity.data
      ? {
          realSessions: clarity.data.realSessions,
          botSessions: clarity.data.botSessions,
          botRate: clarity.data.botRate,
          scrollDepth: clarity.data.scrollDepth,
          activeTimeSec: clarity.data.activeTimeSec,
          quickBacks: clarity.data.quickBacks,
          rageClicks: clarity.data.rageClicks,
          deadClicks: clarity.data.deadClicks,
        }
      : null,
    clarityError: clarity.error,
    error,
  };
}

export async function fetchLandingCtasPageData(): Promise<LandingCtasPageData> {
  const emptySummary = {
    counts: emptyCtaCounts(),
    daily: [],
    conversionRate: null,
    totalEvents: 0,
    totalValueUsd: 0,
  };

  const [cta, metaAds, metaPixel] = await Promise.all([
    safeFetch('cta_events', () => fetchCtaEventsPageSummary(90)),
    safeFetch('meta_ads_30d', () => fetchMetaAds('last_30d')),
    safeFetch('meta_pixel_events', () => fetchMetaPixelEventStats(30)),
  ]);

  return {
    cta: cta.data ?? {
      landing: emptySummary,
      app: emptySummary,
      all: emptySummary,
      planComparison: [],
    },
    metaAds: metaAds.data ?? [],
    metaPixelEvents: metaPixel.data ?? [],
    metaAdsError: metaAds.error,
    metaPixelError: metaPixel.error,
  };
}
