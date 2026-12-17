-- Add an atomic, service-only state transition for processing refund legs.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  DROP CONSTRAINT IF EXISTS tester_tips_processing_tester_refund_status_check,
  DROP CONSTRAINT IF EXISTS tester_tips_processing_developer_refund_status_check,
  DROP CONSTRAINT IF EXISTS tester_tips_processing_application_fee_offset_status_check;

ALTER TABLE playtested_studios.tester_tips
  ADD CONSTRAINT tester_tips_processing_tester_refund_status_check
    CHECK (processing_tester_refund_status IN ('not_started','pending','succeeded','failed','manual_review','not_required')),
  ADD CONSTRAINT tester_tips_processing_developer_refund_status_check
    CHECK (processing_developer_refund_status IN ('not_started','pending','succeeded','failed','manual_review','not_required')),
  ADD CONSTRAINT tester_tips_processing_application_fee_offset_status_check
    CHECK (processing_application_fee_offset_status IN ('not_started','pending','succeeded','failed','manual_review','not_required'));

CREATE OR REPLACE FUNCTION public.tester_tip_set_processing_refund_leg(
  p_tip_id uuid,
  p_leg text,
  p_status text,
  p_refund_id text DEFAULT NULL,
  p_shortfall_pence integer DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_tip playtested_studios.tester_tips%rowtype;
  v_old_status text;
  v_old_id text;
  v_new_status text;
  v_new_id text;
BEGIN
  IF p_tip_id IS NULL OR p_leg NOT IN ('tester','developer','application_fee_offset')
     OR p_status NOT IN ('not_started','pending','succeeded','failed','manual_review','not_required')
     OR (p_shortfall_pence IS NOT NULL AND p_shortfall_pence < 0)
     OR (p_refund_id IS NOT NULL AND (
       (p_leg = 'developer' AND p_refund_id !~ '^re_[A-Za-z0-9_]+$')
       OR (p_leg IN ('tester','application_fee_offset') AND p_refund_id !~ '^fr_[A-Za-z0-9_]+$')
     ))
     OR (p_status IN ('not_started','not_required') AND p_refund_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid processing refund leg transition.';
  END IF;

  SELECT * INTO v_tip FROM playtested_studios.tester_tips WHERE id=p_tip_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tester tip not found.'; END IF;

  CASE p_leg
    WHEN 'tester' THEN
      v_old_status := v_tip.processing_tester_refund_status;
      v_old_id := v_tip.processing_tester_refund_id;
    WHEN 'developer' THEN
      v_old_status := v_tip.processing_developer_refund_status;
      v_old_id := v_tip.processing_developer_refund_id;
    ELSE
      v_old_status := v_tip.processing_application_fee_offset_status;
      v_old_id := v_tip.processing_application_fee_offset_id;
  END CASE;

  IF v_old_id IS NOT NULL AND p_refund_id IS NOT NULL AND v_old_id <> p_refund_id THEN
    RAISE EXCEPTION 'Processing refund leg cannot be rebound to another Stripe refund.';
  END IF;
  IF v_old_status IN ('succeeded','not_required') AND p_status <> v_old_status THEN
    RAISE EXCEPTION 'Completed processing refund leg is immutable.';
  END IF;
  IF v_old_status = 'failed' AND p_status NOT IN ('failed','pending','manual_review') THEN
    RAISE EXCEPTION 'Failed processing refund leg requires an explicit retry or review.';
  END IF;
  IF v_old_status = 'manual_review' AND p_status NOT IN ('manual_review','pending') THEN
    RAISE EXCEPTION 'Manual-review processing refund leg requires explicit retry.';
  END IF;

  v_new_status := p_status;
  v_new_id := coalesce(v_old_id,p_refund_id);

  IF p_leg = 'tester' THEN
    UPDATE playtested_studios.tester_tips SET
      processing_tester_refund_status=v_new_status,
      processing_tester_refund_id=v_new_id
    WHERE id=p_tip_id;
  ELSIF p_leg = 'developer' THEN
    UPDATE playtested_studios.tester_tips SET
      processing_developer_refund_status=v_new_status,
      processing_developer_refund_id=v_new_id
    WHERE id=p_tip_id;
  ELSE
    UPDATE playtested_studios.tester_tips SET
      processing_application_fee_offset_status=v_new_status,
      processing_application_fee_offset_id=v_new_id
    WHERE id=p_tip_id;
  END IF;

  UPDATE playtested_studios.tester_tips t
  SET processing_fee_shortfall_pence=coalesce(p_shortfall_pence,t.processing_fee_shortfall_pence),
      processing_fee_reconciliation_status=CASE
        WHEN t.processing_tester_refund_status IN ('failed','manual_review')
          OR t.processing_developer_refund_status IN ('failed','manual_review')
          OR t.processing_application_fee_offset_status IN ('failed','manual_review') THEN 'failed'
        WHEN coalesce(p_shortfall_pence,t.processing_fee_shortfall_pence) > 0 THEN 'shortfall'
        WHEN t.processing_tester_refund_status IN ('succeeded','not_required')
          AND t.processing_developer_refund_status IN ('succeeded','not_required')
          AND t.processing_application_fee_offset_status IN ('succeeded','not_required') THEN 'reconciled'
        WHEN t.processing_tester_refund_status <> 'not_started'
          OR t.processing_developer_refund_status <> 'not_started'
          OR t.processing_application_fee_offset_status <> 'not_started' THEN 'pending'
        ELSE 'not_started'
      END,
      processing_reconciliation_updated_at=clock_timestamp(),
      updated_at=clock_timestamp()
  WHERE t.id=p_tip_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_set_processing_refund_leg(uuid,text,text,text,integer)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_set_processing_refund_leg(uuid,text,text,text,integer)
TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
