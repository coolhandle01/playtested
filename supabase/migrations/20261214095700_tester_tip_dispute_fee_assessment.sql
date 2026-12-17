-- Store the evidence and payment facts used to assess Stripe countered-dispute fee eligibility.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  ADD COLUMN IF NOT EXISTS stripe_countered_fee_eligible boolean,
  ADD COLUMN IF NOT EXISTS stripe_countered_fee_reason text
    CHECK (stripe_countered_fee_reason IS NULL OR stripe_countered_fee_reason IN
      ('not_a_card_payment','warning_or_enquiry','third_or_later_dispute','evidence_not_submitted',
       'smart_disputes','no_evidence','fee_returned_won','fee_applies')),
  ADD COLUMN IF NOT EXISTS stripe_dispute_index_on_charge integer
    CHECK (stripe_dispute_index_on_charge IS NULL OR stripe_dispute_index_on_charge >= 0),
  ADD COLUMN IF NOT EXISTS stripe_dispute_payment_method_type text,
  ADD COLUMN IF NOT EXISTS stripe_dispute_evidence_submission_count integer
    CHECK (stripe_dispute_evidence_submission_count IS NULL OR stripe_dispute_evidence_submission_count >= 0),
  ADD COLUMN IF NOT EXISTS stripe_dispute_evidence_submission_method text,
  ADD COLUMN IF NOT EXISTS stripe_dispute_has_evidence boolean;

CREATE OR REPLACE FUNCTION public.tester_tip_record_dispute_assessment(
  p_tip_id uuid,
  p_payment_intent_id text,
  p_charge_id text,
  p_dispute_id text,
  p_dispute_status text,
  p_dispute_fee_pence integer,
  p_dispute_fee_currency text,
  p_dispute_closed_at timestamptz,
  p_event_created_at timestamptz,
  p_countered_fee_eligible boolean,
  p_countered_fee_reason text,
  p_dispute_index_on_charge integer,
  p_payment_method_type text,
  p_evidence_submission_count integer,
  p_evidence_submission_method text,
  p_has_evidence boolean
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_countered_fee_eligible IS NULL
     OR p_countered_fee_reason IS NULL OR p_countered_fee_reason NOT IN
       ('not_a_card_payment','warning_or_enquiry','third_or_later_dispute','evidence_not_submitted',
        'smart_disputes','no_evidence','fee_returned_won','fee_applies')
     OR p_dispute_index_on_charge IS NULL OR p_dispute_index_on_charge < 0
     OR (p_payment_method_type IS NOT NULL AND p_payment_method_type !~ '^[a-z_]+$')
     OR (p_evidence_submission_count IS NOT NULL AND p_evidence_submission_count < 0) THEN
    RAISE EXCEPTION 'Invalid Stripe countered-dispute fee assessment.';
  END IF;

  PERFORM public.tester_tip_record_dispute(
    p_tip_id,p_payment_intent_id,p_charge_id,p_dispute_id,p_dispute_status,
    p_dispute_fee_pence,p_dispute_fee_currency,p_dispute_closed_at,p_event_created_at
  );

  UPDATE playtested_studios.tester_tips
  SET stripe_countered_fee_eligible = p_countered_fee_eligible,
      stripe_countered_fee_reason = p_countered_fee_reason,
      stripe_dispute_index_on_charge = p_dispute_index_on_charge,
      stripe_dispute_payment_method_type = p_payment_method_type,
      stripe_dispute_evidence_submission_count = p_evidence_submission_count,
      stripe_dispute_evidence_submission_method = p_evidence_submission_method,
      stripe_dispute_has_evidence = p_has_evidence,
      updated_at = clock_timestamp()
  WHERE id = p_tip_id
    AND stripe_dispute_id = p_dispute_id
    AND (p_event_created_at IS NULL OR stripe_dispute_event_created_at = p_event_created_at);
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_record_dispute_assessment(
  uuid,text,text,text,text,integer,text,timestamptz,timestamptz,boolean,text,integer,text,integer,text,boolean
) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_record_dispute_assessment(
  uuid,text,text,text,text,integer,text,timestamptz,timestamptz,boolean,text,integer,text,integer,text,boolean
) TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
