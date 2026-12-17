-- Add explicit developer-funded processing allowance and reconciliation fields.
-- Existing GBP ledger values and historical records retain their original meaning.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  ADD COLUMN IF NOT EXISTS processing_fee_allowance_pence integer NOT NULL DEFAULT 0
    CHECK (processing_fee_allowance_pence >= 0),
  ADD COLUMN IF NOT EXISTS application_fee_amount_pence integer
    CHECK (application_fee_amount_pence IS NULL OR application_fee_amount_pence >= 0),
  ADD COLUMN IF NOT EXISTS actual_fx_fee_pence integer NOT NULL DEFAULT 0
    CHECK (actual_fx_fee_pence >= 0),
  ADD COLUMN IF NOT EXISTS processing_fee_shortfall_pence integer NOT NULL DEFAULT 0
    CHECK (processing_fee_shortfall_pence >= 0),
  ADD COLUMN IF NOT EXISTS processing_fee_reconciliation_status text NOT NULL DEFAULT 'not_started'
    CHECK (processing_fee_reconciliation_status IN ('not_started','pending','reconciled','shortfall','failed'));

-- The Checkout charge now includes the allowance. The application fee is the
-- platform fee plus the allowance, while the tester reward remains unchanged.
ALTER TABLE playtested_studios.tester_tips
  DROP CONSTRAINT IF EXISTS tester_tips_total_amount_pence_check;
ALTER TABLE playtested_studios.tester_tips
  ADD CONSTRAINT tester_tips_total_amount_pence_check
  CHECK (total_amount_pence = tip_amount_pence + platform_fee_pence + processing_fee_allowance_pence);

-- Existing rows are historical two-line checkouts. Preserve their original
-- total and set application_fee_amount to the historical platform fee.
UPDATE playtested_studios.tester_tips
SET application_fee_amount_pence = platform_fee_pence
WHERE application_fee_amount_pence IS NULL;

CREATE OR REPLACE FUNCTION public.tester_tip_record_processing_fee_refund(
  p_tip_id uuid,
  p_charge_id text,
  p_actual_processing_fee_pence integer,
  p_actual_fx_fee_pence integer,
  p_refund_pence integer,
  p_refund_id text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_application_fee integer;
BEGIN
  IF p_charge_id IS NULL OR p_charge_id !~ '^ch_[A-Za-z0-9]+$'
     OR p_actual_processing_fee_pence IS NULL OR p_actual_processing_fee_pence < 0
     OR p_actual_fx_fee_pence IS NULL OR p_actual_fx_fee_pence < 0
     OR p_refund_pence IS NULL OR p_refund_pence < 0
     OR p_refund_pence > p_actual_processing_fee_pence + p_actual_fx_fee_pence
     OR (p_refund_pence > 0 AND (p_refund_id IS NULL OR p_refund_id !~ '^fr_[A-Za-z0-9]+$'))
     OR (p_refund_pence = 0 AND p_refund_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Invalid processing fee reconciliation.';
  END IF;

  UPDATE playtested_studios.tester_tips
  SET stripe_charge_id = coalesce(stripe_charge_id, p_charge_id),
      actual_processing_fee_pence = p_actual_processing_fee_pence,
      actual_fx_fee_pence = p_actual_fx_fee_pence,
      stripe_processing_fee_refund_pence = p_refund_pence,
      stripe_application_fee_refund_id = p_refund_id,
      processing_fee_shortfall_pence = greatest(0,
        p_actual_processing_fee_pence + p_actual_fx_fee_pence - p_refund_pence),
      processing_fee_reconciliation_status = CASE
        WHEN p_refund_pence = p_actual_processing_fee_pence + p_actual_fx_fee_pence THEN 'reconciled'
        WHEN p_refund_pence > 0 THEN 'shortfall'
        ELSE 'shortfall'
      END,
      updated_at = clock_timestamp()
  WHERE id = p_tip_id
    AND (stripe_charge_id IS NULL OR stripe_charge_id = p_charge_id)
    AND p_refund_pence <= coalesce(application_fee_amount_pence, platform_fee_pence);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tip not found, charge ID conflicts, or reimbursement exceeds the application fee.';
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_record_processing_fee_refund(uuid,text,integer,integer,integer,text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_record_processing_fee_refund(uuid,text,integer,integer,integer,text)
TO service_role;

CREATE OR REPLACE FUNCTION public.tester_tip_get_checkout_recovery_v2(p_test_id uuid,p_developer_id uuid)
RETURNS TABLE(
  id uuid,tip_amount_pence integer,platform_fee_pence integer,total_amount_pence integer,
  status text,stripe_connected_account_id text,stripe_checkout_session_id text,
  stripe_checkout_expires_at timestamptz,stripe_checkout_success_url text,stripe_checkout_cancel_url text,
  created_at timestamptz,checkout_recovery_version boolean,
  processing_fee_allowance_pence integer,application_fee_amount_pence integer
)
LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT t.id,t.tip_amount_pence,t.platform_fee_pence,t.total_amount_pence,t.status,
    t.stripe_connected_account_id,t.stripe_checkout_session_id,t.stripe_checkout_expires_at,
    t.stripe_checkout_success_url,t.stripe_checkout_cancel_url,t.created_at,t.checkout_recovery_version,
    t.processing_fee_allowance_pence,t.application_fee_amount_pence
  FROM playtested_studios.tester_tips t
  WHERE t.test_id=p_test_id AND t.developer_id=p_developer_id
    AND t.status NOT IN ('failed','expired')
  ORDER BY t.created_at DESC LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_get_checkout_recovery_v2(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_get_checkout_recovery_v2(uuid,uuid) TO service_role;


-- New ledger entry contract. Keep the legacy six-argument RPC for existing
-- callers until the checkout route is migrated; new payments must supply an
-- explicit processing allowance and persist the complete application fee.
CREATE OR REPLACE FUNCTION public.tester_tip_create_ledger(
  p_test_id uuid,p_developer_id uuid,p_tip_amount_pence integer,
  p_platform_fee_pence integer,p_processing_fee_allowance_pence integer,
  p_total_amount_pence integer,p_fee_rules_snapshot jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_test public.community_game_tests%rowtype;
  v_campaign public.community_playtests%rowtype;
  v_id uuid;
  v_fee integer;
  v_country_surcharge integer := coalesce((p_fee_rules_snapshot->0->>'country_surcharge_pence')::integer,0);
BEGIN
  IF p_tip_amount_pence NOT BETWEEN 300 AND 3000
     OR p_platform_fee_pence < 0
     OR p_processing_fee_allowance_pence < 0
     OR p_total_amount_pence <> p_tip_amount_pence + p_platform_fee_pence + p_processing_fee_allowance_pence THEN
    RAISE EXCEPTION 'Invalid tester tip amounts.';
  END IF;
  SELECT * INTO v_test FROM public.community_game_tests WHERE id=p_test_id FOR UPDATE;
  IF NOT FOUND OR v_test.status IS DISTINCT FROM 'reviewed'
     OR v_test.review_outcome IS DISTINCT FROM 'accepted'
     OR v_test.replacement_at IS NOT NULL
     OR v_test.feedback_usefulness IS DISTINCT FROM 'useful' THEN
    RAISE EXCEPTION 'Tips are available only for accepted feedback marked Useful.';
  END IF;
  SELECT * INTO v_campaign FROM public.community_playtests WHERE id=v_test.playtest_id;
  IF NOT FOUND OR v_campaign.developer_id IS DISTINCT FROM p_developer_id OR v_test.tester_id=p_developer_id THEN
    RAISE EXCEPTION 'Only the playtest owner can tip this tester.';
  END IF;
  SELECT playtested_studios.calculate_tester_tip_fee_pence(p_tip_amount_pence) INTO v_fee;
  IF v_fee + v_country_surcharge IS DISTINCT FROM p_platform_fee_pence THEN
    RAISE EXCEPTION 'The fee quote changed. Please calculate the total again.';
  END IF;
  INSERT INTO playtested_studios.tester_tips(
    test_id,playtest_id,developer_id,tester_id,tip_amount_pence,
    platform_fee_pence,processing_fee_allowance_pence,application_fee_amount_pence,
    total_amount_pence,fee_rules_snapshot,status
  ) VALUES(
    v_test.id,v_test.playtest_id,p_developer_id,v_test.tester_id,p_tip_amount_pence,
    p_platform_fee_pence,p_processing_fee_allowance_pence,
    p_platform_fee_pence+p_processing_fee_allowance_pence,
    p_total_amount_pence,coalesce(p_fee_rules_snapshot,'[]'::jsonb),'pending'
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,jsonb)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,jsonb)
TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
