-- Processing allowance rates are explicit, auditable and disabled until verified.
-- No rates are seeded: unsupported or unverified corridors must remain unavailable.
BEGIN;

CREATE TABLE IF NOT EXISTS playtested_studios.tester_tip_processing_allowance_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payout_country char(2) NOT NULL CHECK (payout_country ~ '^[A-Z]{2}$'),
  charge_currency char(3) NOT NULL CHECK (charge_currency ~ '^[a-z]{3}$'),
  card_origin text NOT NULL CHECK (card_origin IN ('domestic','eea','international','unknown')),
  processing_rate_bps integer NOT NULL CHECK (processing_rate_bps BETWEEN 0 AND 10000),
  processing_fixed_pence integer NOT NULL DEFAULT 0 CHECK (processing_fixed_pence >= 0),
  fx_rate_bps integer NOT NULL DEFAULT 0 CHECK (fx_rate_bps BETWEEN 0 AND 10000),
  fx_fixed_pence integer NOT NULL DEFAULT 0 CHECK (fx_fixed_pence >= 0),
  enabled boolean NOT NULL DEFAULT false,
  verification_reference text,
  verification_notes text,
  updated_by uuid,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (payout_country, charge_currency, card_origin),
  CHECK (
    enabled = false OR
    (verification_reference IS NOT NULL AND length(btrim(verification_reference)) > 0)
  )
);

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON playtested_studios.tester_tip_processing_allowance_rules FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.tester_tip_get_processing_allowance_rule(
  p_payout_country text,
  p_charge_currency text,
  p_card_origin text
) RETURNS TABLE (
  id uuid,
  payout_country text,
  charge_currency text,
  card_origin text,
  processing_rate_bps integer,
  processing_fixed_pence integer,
  fx_rate_bps integer,
  fx_fixed_pence integer,
  enabled boolean,
  verification_reference text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT r.id,r.payout_country::text,r.charge_currency::text,r.card_origin,
    r.processing_rate_bps,r.processing_fixed_pence,r.fx_rate_bps,r.fx_fixed_pence,
    r.enabled,r.verification_reference
  FROM playtested_studios.tester_tip_processing_allowance_rules r
  WHERE r.payout_country = upper(btrim(p_payout_country))
    AND r.charge_currency = lower(btrim(p_charge_currency))
    AND r.card_origin = lower(btrim(p_card_origin))
  LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_get_processing_allowance_rule(text,text,text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_get_processing_allowance_rule(text,text,text)
TO service_role;

COMMENT ON TABLE playtested_studios.tester_tip_processing_allowance_rules IS
  'Verified Stripe connected-account processing and FX allowance rules. Empty by default; enable only after corridor pricing is confirmed.';

NOTIFY pgrst,'reload schema';
COMMIT;
