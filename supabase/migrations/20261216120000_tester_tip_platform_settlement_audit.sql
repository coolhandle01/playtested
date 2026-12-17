-- Record the platform-side ApplicationFee settlement and refund legs.
-- Local-currency tips are only automatically reconciled when the platform's
-- actual net GBP after every ApplicationFee refund is at least £1.00.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  ADD COLUMN IF NOT EXISTS standard_managed_tip boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS minimum_platform_retained_minor integer NOT NULL DEFAULT 100
    CHECK (minimum_platform_retained_minor >= 0),
  ADD COLUMN IF NOT EXISTS minimum_margin_fx_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS minimum_margin_fx_source text,
  ADD COLUMN IF NOT EXISTS minimum_margin_fx_reference_date date,
  ADD COLUMN IF NOT EXISTS platform_fee_balance_transaction_id text,
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_currency text,
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_amount_minor bigint,
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_fee_minor bigint,
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_net_minor bigint,
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_exchange_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_fee_details jsonb,
  ADD COLUMN IF NOT EXISTS platform_fee_refund_balance_transactions jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(platform_fee_refund_balance_transactions) = 'array'),
  ADD COLUMN IF NOT EXISTS platform_fee_net_gbp_minor bigint,
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_status text NOT NULL DEFAULT 'not_started'
    CHECK (platform_fee_settlement_status IN ('not_started','pending','reconciled','manual_review','failed')),
  ADD COLUMN IF NOT EXISTS platform_fee_settlement_reason text;

-- Replace the legacy GBP-only amount and currency checks. The new ledger RPC
-- validates the currency-specific minimum/maximum and exact total including
-- the processing allowance before inserting a row.
ALTER TABLE playtested_studios.tester_tips
  DROP CONSTRAINT IF EXISTS tester_tips_check,
  DROP CONSTRAINT IF EXISTS tester_tips_currency_check,
  DROP CONSTRAINT IF EXISTS tester_tips_tip_amount_pence_check,
  ADD CONSTRAINT tester_tips_currency_check
    CHECK (currency IN ('gbp','usd','cad','eur','czk','dkk','huf','chf','nok','pln','ron','sek'));

ALTER TABLE playtested_studios.tester_tips
  ADD CONSTRAINT tester_tips_platform_fee_settlement_currency_check
    CHECK (platform_fee_settlement_currency IS NULL OR platform_fee_settlement_currency ~ '^[a-z]{3}$');

COMMENT ON COLUMN playtested_studios.tester_tips.standard_managed_tip IS
  'True only for tips created by the Standard managed-pricing local-currency ledger contract. Existing historical Express tips remain false and are excluded from the new release pause guard.';
COMMENT ON COLUMN playtested_studios.tester_tips.minimum_platform_retained_minor IS
  'Minimum Playtested fee retained in the tip charge currency, calculated from the GBP minimum using a recorded FX reference and buffer.';
COMMENT ON COLUMN playtested_studios.tester_tips.minimum_margin_fx_rate IS
  'ECB GBP-to-charge-currency reference rate, including the configured safety uplift, used to calculate the minimum retained amount.';
COMMENT ON COLUMN playtested_studios.tester_tips.platform_fee_balance_transaction_id IS
  'Platform-account BalanceTransaction for the direct-charge ApplicationFee.';
COMMENT ON COLUMN playtested_studios.tester_tips.platform_fee_settlement_net_minor IS
  'Actual net amount credited to the platform by the ApplicationFee BalanceTransaction, in platform settlement minor units.';
COMMENT ON COLUMN playtested_studios.tester_tips.platform_fee_refund_balance_transactions IS
  'Itemised platform-account BalanceTransactions for every ApplicationFee refund; used to calculate the actual retained GBP margin.';
COMMENT ON COLUMN playtested_studios.tester_tips.platform_fee_net_gbp_minor IS
  'Actual platform net after all ApplicationFee refund BalanceTransactions, expressed in GBP minor units. NULL unless every leg is verified in GBP.';

-- Remove the old GBP-only service RPC so no caller can bypass the local-currency evidence contract.
DROP FUNCTION IF EXISTS public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,jsonb);

-- New local-currency ledger contract. Amount columns named *_pence retain
-- their historical names but contain minor units of the explicit currency.
CREATE OR REPLACE FUNCTION public.tester_tip_create_ledger(
  p_test_id uuid,
  p_developer_id uuid,
  p_tip_amount_pence integer,
  p_platform_fee_pence integer,
  p_processing_fee_allowance_pence integer,
  p_total_amount_pence integer,
  p_currency text,
  p_minimum_platform_retained_minor integer,
  p_minimum_margin_fx_rate numeric,
  p_minimum_margin_fx_source text,
  p_minimum_margin_fx_reference_date date,
  p_fee_rules_snapshot jsonb
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_test public.community_game_tests%rowtype;
  v_campaign public.community_playtests%rowtype;
  v_id uuid;
  v_fee integer;
  v_country_surcharge integer := 0;
  v_snapshot jsonb;
  v_payout_country text;
  v_charge_currency text;
  v_settlement_currency text;
  v_card_origin text;
  v_rule_id uuid;
  v_snapshot_allowance integer;
  v_snapshot_minimum integer;
  v_snapshot_fx_rate numeric;
  v_snapshot_fx_source text;
  v_snapshot_fx_date date;
  v_rule_verified boolean := false;
  v_min_tip_minor integer;
  v_max_tip_minor integer;
BEGIN
  IF p_platform_fee_pence < 0
     OR p_processing_fee_allowance_pence < 0
     OR p_total_amount_pence <> p_tip_amount_pence + p_platform_fee_pence + p_processing_fee_allowance_pence
     OR p_currency NOT IN ('gbp','usd','cad','eur','czk','dkk','huf','chf','nok','pln','ron','sek')
     OR p_minimum_platform_retained_minor IS NULL OR p_minimum_platform_retained_minor < 1
     OR p_minimum_margin_fx_rate IS NULL OR p_minimum_margin_fx_rate <= 0
     OR p_minimum_margin_fx_source IS NULL OR length(btrim(p_minimum_margin_fx_source)) = 0
     OR (p_currency = 'gbp' AND (p_minimum_margin_fx_source <> 'GBP_FIXED' OR p_minimum_margin_fx_rate <> 1 OR p_minimum_margin_fx_reference_date IS NOT NULL))
     OR (p_currency <> 'gbp' AND (p_minimum_margin_fx_source <> 'ECB_EXR_DAILY_REFERENCE_PLUS_500BPS' OR p_minimum_margin_fx_reference_date IS NULL)) THEN
    RAISE EXCEPTION 'Invalid tester tip currency, margin quote or amounts.';
  END IF;

  v_min_tip_minor := ceil(500 * p_minimum_margin_fx_rate /
    CASE WHEN p_currency = 'gbp' THEN 1 ELSE 1.05 END)::integer;
  v_max_tip_minor := floor(3000 * p_minimum_margin_fx_rate /
    CASE WHEN p_currency = 'gbp' THEN 1 ELSE 1.05 END)::integer;
  IF p_tip_amount_pence NOT BETWEEN v_min_tip_minor AND v_max_tip_minor THEN
    RAISE EXCEPTION 'Tester tip must be between the supported local-currency equivalent of £5 and £30.';
  END IF;

  IF jsonb_typeof(p_fee_rules_snapshot) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_fee_rules_snapshot) < 1
     OR jsonb_typeof(p_fee_rules_snapshot->0) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'A complete verified processing-pricing snapshot is required.';
  END IF;

  v_snapshot := p_fee_rules_snapshot->0;
  v_country_surcharge := coalesce((v_snapshot->>'country_surcharge_pence')::integer,0);
  v_payout_country := upper(btrim(v_snapshot->>'payout_country'));
  v_charge_currency := lower(btrim(v_snapshot->>'charge_currency'));
  v_settlement_currency := lower(btrim(v_snapshot->>'settlement_currency'));
  v_card_origin := lower(btrim(v_snapshot->>'card_origin_rule'));
  v_rule_id := nullif(v_snapshot->>'processing_allowance_rule_id','')::uuid;
  v_snapshot_allowance := nullif(v_snapshot->>'processing_fee_allowance_pence','')::integer;
  v_snapshot_minimum := nullif(v_snapshot->>'minimum_platform_retained_minor','')::integer;
  v_snapshot_fx_rate := nullif(v_snapshot->>'minimum_margin_fx_rate','')::numeric;
  v_snapshot_fx_source := nullif(v_snapshot->>'minimum_margin_fx_source','');
  v_snapshot_fx_date := nullif(v_snapshot->>'minimum_margin_fx_reference_date','')::date;

  IF v_country_surcharge < 0
     OR (p_currency = 'gbp' AND v_country_surcharge NOT IN (0,20))
     OR v_payout_country !~ '^[A-Z]{2}$'
     OR v_charge_currency IS DISTINCT FROM p_currency
     OR v_settlement_currency IS DISTINCT FROM p_currency
     OR v_card_origin NOT IN ('domestic','eea','uk','international')
     OR v_rule_id IS NULL
     OR v_snapshot_allowance IS DISTINCT FROM p_processing_fee_allowance_pence
     OR v_snapshot_minimum IS DISTINCT FROM p_minimum_platform_retained_minor
     OR v_snapshot_fx_rate IS DISTINCT FROM p_minimum_margin_fx_rate
     OR v_snapshot_fx_source IS DISTINCT FROM p_minimum_margin_fx_source
     OR v_snapshot_fx_date IS DISTINCT FROM p_minimum_margin_fx_reference_date
     OR p_platform_fee_pence < ceil(p_minimum_platform_retained_minor * 1.05) THEN
    RAISE EXCEPTION 'The local-currency checkout snapshot is inconsistent or below the minimum retained margin.';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM playtested_studios.tester_tip_processing_allowance_rules r
    WHERE r.id = v_rule_id
      AND r.payout_country = v_payout_country
      AND r.charge_currency = v_charge_currency
      AND r.settlement_currency = v_settlement_currency
      AND r.card_origin = v_card_origin
      AND r.processing_rate_bps = nullif(v_snapshot->>'processing_rate_bps','')::integer
      AND r.processing_fixed_pence = nullif(v_snapshot->>'processing_fixed_pence','')::integer
      AND r.fx_rate_bps = nullif(v_snapshot->>'fx_rate_bps','')::integer
      AND r.fx_fixed_pence = nullif(v_snapshot->>'fx_fixed_pence','')::integer
      AND r.verification_reference = nullif(v_snapshot->>'processing_verification_reference','')
      AND r.enabled
      AND r.verification_reference ~
        '^(ACCOUNT_VERIFIED|STRIPE_SUPPORT_CASE):[0-9]{4}-[0-9]{2}-[0-9]{2}:.+'
  ) INTO v_rule_verified;
  IF NOT v_rule_verified THEN
    RAISE EXCEPTION 'The exact processing allowance rule is not enabled with dated verification evidence.';
  END IF;

  IF p_currency = 'gbp' THEN
    SELECT playtested_studios.calculate_tester_tip_fee_pence(p_tip_amount_pence) INTO v_fee;
    IF v_fee + v_country_surcharge > p_platform_fee_pence THEN
      RAISE EXCEPTION 'The fee quote changed. Please calculate the total again.';
    END IF;
  END IF;

  SELECT * INTO v_test FROM public.community_game_tests
  WHERE id=p_test_id FOR UPDATE;
  IF NOT FOUND OR v_test.status IS DISTINCT FROM 'reviewed'
     OR v_test.review_outcome IS DISTINCT FROM 'accepted'
     OR v_test.replacement_at IS NOT NULL
     OR v_test.feedback_usefulness IS DISTINCT FROM 'useful' THEN
    RAISE EXCEPTION 'Tips are available only for accepted feedback marked Useful.';
  END IF;
  SELECT * INTO v_campaign FROM public.community_playtests WHERE id=v_test.playtest_id;
  IF NOT FOUND OR v_campaign.developer_id IS DISTINCT FROM p_developer_id
     OR v_test.tester_id=p_developer_id THEN
    RAISE EXCEPTION 'Only the playtest owner can tip this tester.';
  END IF;

  INSERT INTO playtested_studios.tester_tips(
    test_id,playtest_id,developer_id,tester_id,tip_amount_pence,
    platform_fee_pence,processing_fee_allowance_pence,application_fee_amount_pence,
    total_amount_pence,currency,minimum_platform_retained_minor,
    minimum_margin_fx_rate,minimum_margin_fx_source,minimum_margin_fx_reference_date,
    standard_managed_tip,fee_rules_snapshot,status
  ) VALUES(
    v_test.id,v_test.playtest_id,p_developer_id,v_test.tester_id,p_tip_amount_pence,
    p_platform_fee_pence,p_processing_fee_allowance_pence,
    p_platform_fee_pence+p_processing_fee_allowance_pence,
    p_total_amount_pence,p_currency,p_minimum_platform_retained_minor,
    p_minimum_margin_fx_rate,p_minimum_margin_fx_source,p_minimum_margin_fx_reference_date,
    true,coalesce(p_fee_rules_snapshot,'[]'::jsonb),'pending'
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,text,integer,numeric,text,date,jsonb)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,text,integer,numeric,text,date,jsonb)
TO service_role;

-- Extend checkout recovery with the saved currency and margin snapshot fields.
DROP FUNCTION IF EXISTS public.tester_tip_get_checkout_recovery_v2(uuid,uuid);
CREATE FUNCTION public.tester_tip_get_checkout_recovery_v2(p_test_id uuid,p_developer_id uuid)
RETURNS TABLE(
  id uuid,tip_amount_pence integer,platform_fee_pence integer,total_amount_pence integer,
  status text,stripe_connected_account_id text,stripe_checkout_session_id text,
  stripe_checkout_expires_at timestamptz,stripe_checkout_success_url text,stripe_checkout_cancel_url text,
  created_at timestamptz,checkout_recovery_version boolean,
  processing_fee_allowance_pence integer,application_fee_amount_pence integer,
  currency text,minimum_platform_retained_minor integer,minimum_margin_fx_rate numeric,
  minimum_margin_fx_source text,minimum_margin_fx_reference_date date
)
LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT t.id,t.tip_amount_pence,t.platform_fee_pence,t.total_amount_pence,t.status,
    t.stripe_connected_account_id,t.stripe_checkout_session_id,t.stripe_checkout_expires_at,
    t.stripe_checkout_success_url,t.stripe_checkout_cancel_url,t.created_at,t.checkout_recovery_version,
    t.processing_fee_allowance_pence,t.application_fee_amount_pence,
    t.currency,t.minimum_platform_retained_minor,t.minimum_margin_fx_rate,
    t.minimum_margin_fx_source,t.minimum_margin_fx_reference_date
  FROM playtested_studios.tester_tips t
  WHERE t.test_id=p_test_id AND t.developer_id=p_developer_id
    AND t.status NOT IN ('failed','expired')
  ORDER BY t.created_at DESC LIMIT 1;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_get_checkout_recovery_v2(uuid,uuid)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_get_checkout_recovery_v2(uuid,uuid)
TO service_role;

-- Keep the emergency pause active until platform-side application-fee
-- settlement and all fee-refund BalanceTransactions are reconciled in GBP.
CREATE OR REPLACE FUNCTION public.admin_list_unreconciled_tester_tips()
RETURNS TABLE (
  tip_id uuid,
  tip_created_at timestamptz,
  tip_status text,
  reconciliation_status text,
  reason text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT
    t.id,
    t.created_at,
    t.status,
    t.processing_fee_reconciliation_status,
    concat_ws('; ',
      CASE WHEN t.stripe_charge_id IS NULL THEN 'Stripe charge ID missing' END,
      CASE WHEN t.actual_processing_fee_pence IS NULL THEN 'Actual Stripe processing fee missing' END,
      CASE WHEN t.processing_fee_reconciliation_status IS DISTINCT FROM 'reconciled'
        THEN 'Processing-fee reconciliation not complete' END,
      CASE WHEN (t.processing_tester_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_tester_refund_status IS DISTINCT FROM 'not_required')
        THEN 'Tester reimbursement not complete' END,
      CASE WHEN (t.processing_developer_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_developer_refund_status IS DISTINCT FROM 'not_required')
        THEN 'Developer allowance return not complete' END,
      CASE WHEN (t.processing_application_fee_offset_status IS DISTINCT FROM 'succeeded' AND t.processing_application_fee_offset_status IS DISTINCT FROM 'not_required')
        THEN 'Application-fee offset not complete' END,
      CASE WHEN t.platform_fee_balance_transaction_id IS NULL
        THEN 'Platform application-fee BalanceTransaction missing' END,
      CASE WHEN t.platform_fee_settlement_status IS DISTINCT FROM 'reconciled'
        THEN 'Platform application-fee settlement/refund reconciliation not complete' END,
      CASE WHEN t.platform_fee_net_gbp_minor IS NULL OR t.platform_fee_net_gbp_minor < 100
        THEN 'Actual platform net margin below £1.00 or not recorded' END
    )
  FROM playtested_studios.tester_tips t
  WHERE t.standard_managed_tip IS TRUE
    AND t.status IN ('paid','partially_refunded','refunded','disputed')
    AND (
      t.stripe_charge_id IS NULL
      OR t.actual_processing_fee_pence IS NULL
      OR t.processing_fee_reconciliation_status IS DISTINCT FROM 'reconciled'
      OR (t.processing_tester_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_tester_refund_status IS DISTINCT FROM 'not_required')
      OR (t.processing_developer_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_developer_refund_status IS DISTINCT FROM 'not_required')
      OR (t.processing_application_fee_offset_status IS DISTINCT FROM 'succeeded' AND t.processing_application_fee_offset_status IS DISTINCT FROM 'not_required')
      OR t.platform_fee_balance_transaction_id IS NULL
      OR t.platform_fee_settlement_status IS DISTINCT FROM 'reconciled'
      OR t.platform_fee_net_gbp_minor IS NULL
      OR t.platform_fee_net_gbp_minor < 100
    )
  ORDER BY t.created_at ASC, t.id ASC;
$fn$;

REVOKE ALL ON FUNCTION public.admin_list_unreconciled_tester_tips()
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_unreconciled_tester_tips()
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
