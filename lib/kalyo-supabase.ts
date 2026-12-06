import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';

let cached: SupabaseClient | null = null;

/** Prefer sb_secret_ (KALYO_SUPABASE_SECRET_KEY); fall back to legacy JWT service_role. */
export function getKalyoSecretKey(): string | undefined {
  const next =
    process.env.KALYO_SUPABASE_SECRET_KEY?.trim() ||
    process.env.KALYO_SUPABASE_SERVICE_KEY?.trim() ||
    '';
  return next || undefined;
}

export function hasKalyoSupabaseEnv(): boolean {
  return Boolean(process.env.KALYO_SUPABASE_URL?.trim() && getKalyoSecretKey());
}

export function getKalyoClient(): SupabaseClient {
  if (cached) return cached;
  const url = process.env.KALYO_SUPABASE_URL?.trim();
  const key = getKalyoSecretKey();
  if (!url || !key) {
    throw new Error(
      'Missing KALYO_SUPABASE_URL or KALYO_SUPABASE_SECRET_KEY (fallback: KALYO_SUPABASE_SERVICE_KEY)',
    );
  }
  cached = createSupabaseClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return cached;
}
