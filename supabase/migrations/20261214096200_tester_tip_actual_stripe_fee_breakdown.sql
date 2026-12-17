-- Persist the actual processing and FX fee components before refund reconciliation.
BEGIN;

CREATE OR REPLACE FUNCTION public.tester_tip_record_actual_stripe_fees(
  p_tip_id uuid,
  p_actual_processing_fee_pence integer,
  p_actual_fx_fee_pence integer
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_tip_id IS NULL
     OR p_actual_processing_fee_pence IS NULL OR p_actual_processing_fee_pence < 0
     OR p_actual_fx_fee_pence IS NULL OR p_actual_fx_fee_pence < 0 THEN
    RAISE EXCEPTION 'Invalid actual Stripe fee breakdown.';
  END IF;

  UPDATE playtested_studios.tester_tips
  SET actual_processing_fee_pence = p_actual_processing_fee_pence,
      actual_fx_fee_pence = p_actual_fx_fee_pence,
      updated_at = clock_timestamp()
  WHERE id = p_tip_id
    AND (actual_processing_fee_pence IS NULL
      OR (actual_processing_fee_pence = p_actual_processing_fee_pence
        AND actual_fx_fee_pence = p_actual_fx_fee_pence));

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tester tip not found or actual Stripe fee breakdown conflicts with a previous reconciliation.';
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_record_actual_stripe_fees(uuid,integer,integer)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_record_actual_stripe_fees(uuid,integer,integer)
TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
