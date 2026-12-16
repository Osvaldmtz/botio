-- months_covered: how many months the lump-sum payment covers for MRR.
-- Default 12 (annual / legacy manuals). Promo 3x2 uses 3.
-- Safe to re-run.

ALTER TABLE public.manual_payments
  ADD COLUMN IF NOT EXISTS months_covered integer;

UPDATE public.manual_payments
SET months_covered = 12
WHERE months_covered IS NULL;

ALTER TABLE public.manual_payments
  ALTER COLUMN months_covered SET DEFAULT 12;

ALTER TABLE public.manual_payments
  ALTER COLUMN months_covered SET NOT NULL;

ALTER TABLE public.manual_payments
  DROP CONSTRAINT IF EXISTS manual_payments_months_covered_check;

ALTER TABLE public.manual_payments
  ADD CONSTRAINT manual_payments_months_covered_check
  CHECK (months_covered >= 1 AND months_covered <= 120);

COMMENT ON COLUMN public.manual_payments.months_covered IS
  'Months the payment covers for MRR (amount_usd / months_covered). Annual=12, promo 3x2=3.';
