-- Persist Stripe-reported card issuing country using the existing tester-tip ledger field.
-- The checkout UI's test-country selection is never treated as payment evidence.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  ADD COLUMN IF NOT EXISTS stripe_card_country char(2),
  ADD COLUMN IF NOT EXISTS stripe_card_country_recorded_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'playtested_studios.tester_tips'::regclass
      AND conname = 'tester_tips_stripe_card_country_format_check'
  ) THEN
    ALTER TABLE playtested_studios.tester_tips
      ADD CONSTRAINT tester_tips_stripe_card_country_format_check
      CHECK (stripe_card_country IS NULL OR stripe_card_country ~ '^[A-Z]{2}$');
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.tester_tip_record_card_issuing_country(
  p_tip_id uuid,
  p_card_issuing_country text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_tip_id IS NULL OR p_card_issuing_country IS NULL
     OR p_card_issuing_country !~ '^[A-Z]{2}$' THEN
    RAISE EXCEPTION 'Invalid Stripe card issuing country.';
  END IF;

  UPDATE playtested_studios.tester_tips
  SET stripe_card_country = coalesce(stripe_card_country, p_card_issuing_country),
      stripe_card_country_recorded_at = coalesce(stripe_card_country_recorded_at, clock_timestamp()),
      updated_at = clock_timestamp()
  WHERE id = p_tip_id
    AND (stripe_card_country IS NULL OR stripe_card_country = p_card_issuing_country);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tester tip not found or Stripe card issuing country conflicts with its previous record.';
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_record_card_issuing_country(uuid,text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_record_card_issuing_country(uuid,text)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
