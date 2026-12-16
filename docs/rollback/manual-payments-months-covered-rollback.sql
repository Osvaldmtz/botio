-- Rollback months_covered on manual_payments (optional).
ALTER TABLE public.manual_payments
  DROP CONSTRAINT IF EXISTS manual_payments_months_covered_check;
ALTER TABLE public.manual_payments
  DROP COLUMN IF EXISTS months_covered;
