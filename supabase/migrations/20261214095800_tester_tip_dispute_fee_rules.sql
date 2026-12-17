-- Dispute fee amounts are country/currency specific and require verified Stripe pricing.
-- No rates are seeded: never assume UK dispute fees apply to foreign Standard accounts.
BEGIN;

CREATE TABLE IF NOT EXISTS playtested_studios.tester_tip_dispute_fee_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payout_country char(2) NOT NULL CHECK (payout_country ~ '^[A-Z]{2}$'),
  fee_currency char(3) NOT NULL CHECK (fee_currency ~ '^[a-z]{3}$'),
  dispute_received_fee_minor integer NOT NULL CHECK (dispute_received_fee_minor >= 0),
  dispute_countered_fee_minor integer NOT NULL CHECK (dispute_countered_fee_minor >= 0),
  enabled boolean NOT NULL DEFAULT false,
  verification_reference text,
  verification_notes text,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (payout_country, fee_currency),
  CHECK (
    enabled = false OR
    (verification_reference IS NOT NULL AND length(btrim(verification_reference)) > 0)
  )
);

ALTER TABLE playtested_studios.tester_tip_dispute_fee_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON playtested_studios.tester_tip_dispute_fee_rules FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tester_tip_get_dispute_fee_rule(
  p_payout_country text,
  p_fee_currency text
) RETURNS TABLE (
  id uuid,
  payout_country text,
  fee_currency text,
  dispute_received_fee_minor integer,
  dispute_countered_fee_minor integer,
  enabled boolean,
  verification_reference text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT r.id,r.payout_country::text,r.fee_currency::text,
    r.dispute_received_fee_minor,r.dispute_countered_fee_minor,
    r.enabled,r.verification_reference
  FROM playtested_studios.tester_tip_dispute_fee_rules r
  WHERE r.payout_country = upper(btrim(p_payout_country))
    AND r.fee_currency = lower(btrim(p_fee_currency))
  LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_get_dispute_fee_rule(text,text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_get_dispute_fee_rule(text,text)
TO service_role;

COMMENT ON TABLE playtested_studios.tester_tip_dispute_fee_rules IS
  'Verified Stripe dispute received and countered fee prices for connected Standard accounts. Empty and disabled until confirmed per country and currency.';

NOTIFY pgrst,'reload schema';
COMMIT;
