-- Make Stripe processing rules specific to both the connected account's
-- payout country and its actual settlement currency. The same charge currency
-- can incur different costs when Stripe settles into a different currency.
BEGIN;

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
  ADD COLUMN IF NOT EXISTS settlement_currency char(3);

UPDATE playtested_studios.tester_tip_processing_allowance_rules
SET settlement_currency = CASE payout_country
  WHEN 'GB' THEN 'gbp'
  WHEN 'US' THEN 'usd'
  WHEN 'CA' THEN 'cad'
  WHEN 'AT' THEN 'eur'
  WHEN 'BE' THEN 'eur'
  WHEN 'BG' THEN 'eur'
  WHEN 'CY' THEN 'eur'
  WHEN 'DE' THEN 'eur'
  WHEN 'EE' THEN 'eur'
  WHEN 'ES' THEN 'eur'
  WHEN 'FI' THEN 'eur'
  WHEN 'FR' THEN 'eur'
  WHEN 'GR' THEN 'eur'
  WHEN 'HR' THEN 'eur'
  WHEN 'IE' THEN 'eur'
  WHEN 'IT' THEN 'eur'
  WHEN 'LT' THEN 'eur'
  WHEN 'LU' THEN 'eur'
  WHEN 'LV' THEN 'eur'
  WHEN 'MT' THEN 'eur'
  WHEN 'NL' THEN 'eur'
  WHEN 'PT' THEN 'eur'
  WHEN 'SI' THEN 'eur'
  WHEN 'SK' THEN 'eur'
  WHEN 'CZ' THEN 'czk'
  WHEN 'DK' THEN 'dkk'
  WHEN 'HU' THEN 'huf'
  WHEN 'LI' THEN 'chf'
  WHEN 'NO' THEN 'nok'
  WHEN 'PL' THEN 'pln'
  WHEN 'RO' THEN 'ron'
  WHEN 'SE' THEN 'sek'
  ELSE NULL
END
WHERE settlement_currency IS NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM playtested_studios.tester_tip_processing_allowance_rules
    WHERE settlement_currency IS NULL
  ) THEN
    RAISE EXCEPTION 'A tester-tip processing rule has no supported payout-country settlement currency.';
  END IF;
END;
$$;

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
  ALTER COLUMN settlement_currency SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'playtested_studios.tester_tip_processing_allowance_rules'::regclass
      AND conname = 'tester_tip_processing_allowance_rules_settlement_currency_check'
  ) THEN
    ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
      ADD CONSTRAINT tester_tip_processing_allowance_rules_settlement_currency_check
      CHECK (settlement_currency ~ '^[a-z]{3}$');
  END IF;
END;
$$;

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
  DROP CONSTRAINT IF EXISTS tester_tip_processing_allowan_payout_country_charge_currenc_key,
  DROP CONSTRAINT IF EXISTS tester_tip_processing_allowance_rules_card_origin_check;

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
  ADD CONSTRAINT tester_tip_processing_allowance_rules_payout_charge_settlement_origin_key
    UNIQUE (payout_country, charge_currency, settlement_currency, card_origin),
  ADD CONSTRAINT tester_tip_processing_allowance_rules_card_origin_check
    CHECK (card_origin IN ('domestic','eea','uk','international','unknown'));

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
  DROP CONSTRAINT IF EXISTS tester_tip_processing_allowance_verified_reference_check;

ALTER TABLE playtested_studios.tester_tip_processing_allowance_rules
  ADD CONSTRAINT tester_tip_processing_allowance_verified_reference_check
  CHECK (
    NOT enabled OR COALESCE(verification_reference, '') ~
      '^(ACCOUNT_VERIFIED|STRIPE_SUPPORT_CASE):[0-9]{4}-[0-9]{2}-[0-9]{2}:.+'
  );

DROP FUNCTION IF EXISTS public.tester_tip_get_processing_allowance_rule(text,text,text);

CREATE OR REPLACE FUNCTION public.tester_tip_get_processing_allowance_rule(
  p_payout_country text,
  p_charge_currency text,
  p_settlement_currency text,
  p_card_origin text
) RETURNS TABLE (
  id uuid,
  payout_country text,
  charge_currency text,
  settlement_currency text,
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
  SELECT r.id,r.payout_country::text,r.charge_currency::text,
    r.settlement_currency::text,r.card_origin,r.processing_rate_bps,
    r.processing_fixed_pence,r.fx_rate_bps,r.fx_fixed_pence,
    r.enabled,r.verification_reference
  FROM playtested_studios.tester_tip_processing_allowance_rules r
  WHERE r.payout_country = upper(btrim(p_payout_country))
    AND r.charge_currency = lower(btrim(p_charge_currency))
    AND r.settlement_currency = lower(btrim(p_settlement_currency))
    AND r.card_origin = lower(btrim(p_card_origin))
  LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_get_processing_allowance_rule(text,text,text,text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_get_processing_allowance_rule(text,text,text,text)
TO service_role;

COMMENT ON COLUMN playtested_studios.tester_tip_processing_allowance_rules.settlement_currency IS
  'The exact currency into which Stripe settles the connected Merchant account balance. Rules must not be reused across settlement currencies.';

NOTIFY pgrst,'reload schema';
COMMIT;
