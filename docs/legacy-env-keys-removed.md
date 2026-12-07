# Clave legacy de Kalyo quitada (6 dic 2026)

Supabase deshabilitó el JWT `service_role` del proyecto Kalyo el 6 de diciembre de 2026. Botio ya no lo lee.

## Qué se quitó

| Variable | Reemplazo | Por qué |
|---|---|---|
| `KALYO_SUPABASE_SERVICE_KEY` | `KALYO_SUPABASE_SECRET_KEY` | Era el fallback al JWT deshabilitado. `getKalyoSecretKey()` y el cron `kalyo-sync` usan solo `sb_secret_`. |

Se elimina de Vercel (`coloris/botio`, production, preview y development) después del deploy de este cambio. Si development no tenía `KALYO_SUPABASE_SECRET_KEY`, se copia desde production antes de borrar el JWT.

También se quitó de `.env.local.example`.

## Qué no se tocó

`NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` de este proyecto son las claves del Supabase **de Botio** (`ongdjmofytgjlqxuiqft`), no del proyecto Kalyo. El código de `lib/supabase/*` las lee como única fuente, y en Vercel no hay `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` ni `SUPABASE_SECRET_KEY` para reemplazarlas. Borrarlas tumbaría el admin, el login y `kalyo-sync`.
