BEGIN;

CREATE OR REPLACE FUNCTION public.notify_tester_tip_standard_account_required(
  p_test_id uuid,
  p_developer_id uuid,
  p_tip_amount_pence integer
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_test public.community_game_tests%rowtype;
  v_campaign public.community_playtests%rowtype;
  v_amount text;
  v_key text;
  v_has_legacy_account boolean;
BEGIN
  IF p_test_id IS NULL OR p_developer_id IS NULL
     OR p_tip_amount_pence IS NULL OR p_tip_amount_pence NOT BETWEEN 300 AND 3000 THEN
    RAISE EXCEPTION 'Invalid tester tip payout notification details.';
  END IF;

  SELECT * INTO v_test FROM public.community_game_tests WHERE id = p_test_id;
  IF NOT FOUND OR v_test.status IS DISTINCT FROM 'reviewed'
     OR v_test.review_outcome IS DISTINCT FROM 'accepted'
     OR v_test.replacement_at IS NOT NULL
     OR v_test.feedback_usefulness IS DISTINCT FROM 'useful' THEN
    RAISE EXCEPTION 'The feedback is not eligible for a tester tip.';
  END IF;

  SELECT * INTO v_campaign FROM public.community_playtests WHERE id = v_test.playtest_id;
  IF NOT FOUND OR v_campaign.developer_id IS DISTINCT FROM p_developer_id
     OR v_test.tester_id IS NULL OR v_test.tester_id = p_developer_id THEN
    RAISE EXCEPTION 'The developer does not own this tip recipient.';
  END IF;

  v_has_legacy_account := public.tester_tip_has_legacy_express_account(v_test.tester_id);
  IF NOT EXISTS (
    SELECT 1 FROM playtested_studios.tester_stripe_accounts a
    WHERE a.tester_id = v_test.tester_id
      AND (a.merchant_stripe_account_id IS NOT NULL
        OR a.standard_merchant_stripe_account_id IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'The tester does not have a Stripe payout account to migrate or complete.';
  END IF;

  v_amount := '£' || to_char(p_tip_amount_pence::numeric / 100, 'FM999990.00');

  INSERT INTO playtested_studios.tester_tip_payout_setup_waitlist(
    test_id, developer_id, tester_id, tip_amount_pence, notified_ready_at
  ) VALUES (p_test_id, p_developer_id, v_test.tester_id, p_tip_amount_pence, NULL)
  ON CONFLICT (test_id, developer_id) DO UPDATE
    SET tip_amount_pence = EXCLUDED.tip_amount_pence,
        notified_ready_at = NULL
    WHERE playtested_studios.tester_tip_payout_setup_waitlist.notified_ready_at IS NULL;

  -- New key lets testers who received the older wording receive this correction on their next attempt.
  v_key := 'tester-tip-standard-payout-required-v2:' || p_test_id::text || ':' || p_developer_id::text;

  INSERT INTO public.notification_delivery_keys(recipient_id, dedupe_key)
  VALUES (v_test.tester_id, v_key)
  ON CONFLICT DO NOTHING;

  IF FOUND THEN
    UPDATE playtested_studios.tester_tip_payout_setup_waitlist
    SET notified_ready_at = NULL
    WHERE test_id = p_test_id AND developer_id = p_developer_id;

    INSERT INTO public.notifications(
      recipient_id, kind, title, message, href, entity_type, entity_id, dedupe_key
    ) VALUES (
      v_test.tester_id,
      'tester_tip_standard_account_required',
      CASE WHEN v_has_legacy_account
        THEN 'Re-onboard to receive your tip'
        ELSE 'Complete Stripe payout setup'
      END,
      coalesce(nullif(btrim(v_campaign.title), ''), 'Your game') ||
        ' has tried to send you a ' || v_amount || ' tip. ' ||
        CASE WHEN v_has_legacy_account THEN
          'Your previous Playtested Stripe payout account cannot receive new tips. Please re-onboard in Account > Tester rewards to connect and verify your new Stripe-managed payout account. Your existing Stripe account and previous tip records are preserved.'
        ELSE
          'Your new Playtested Stripe payout account is not yet ready to receive tips. Please finish the Stripe setup in Account > Tester rewards.'
        END,
      '/account#tester-payouts', 'playtest', v_campaign.id, v_key
    )
    ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.notify_developers_tester_tip_payout_ready(
  p_tester_id uuid
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_row record;
  v_count integer := 0;
  v_game_name text;
BEGIN
  IF p_tester_id IS NULL THEN RAISE EXCEPTION 'Tester is required.'; END IF;

  FOR v_row IN
    SELECT w.test_id, w.developer_id, w.tester_id, w.tip_amount_pence,
           t.playtest_id, p.title
    FROM playtested_studios.tester_tip_payout_setup_waitlist w
    JOIN public.community_game_tests t ON t.id = w.test_id
    JOIN public.community_playtests p ON p.id = t.playtest_id
    WHERE w.tester_id = p_tester_id
      AND w.notified_ready_at IS NULL
      AND t.status = 'reviewed'
      AND t.review_outcome = 'accepted'
      AND t.replacement_at IS NULL
      AND t.feedback_usefulness = 'useful'
      AND p.developer_id = w.developer_id
    ORDER BY w.created_at
    FOR UPDATE OF w
  LOOP
    v_game_name := coalesce(nullif(btrim(v_row.title), ''), 'The game');
    PERFORM public._create_notification(
      v_row.developer_id,
      'developer_tester_tip_payout_ready',
      'Tester is ready to receive your tip',
      v_game_name || ': the tester has completed the new Stripe payout setup and is verified to receive tips. Please try sending your tip again.',
      '/my-submissions?tab=games',
      'playtest',
      v_row.playtest_id,
      'developer-tester-tip-payout-ready:' || v_row.test_id::text || ':' || v_row.developer_id::text
    );
    UPDATE playtested_studios.tester_tip_payout_setup_waitlist
    SET notified_ready_at = clock_timestamp()
    WHERE test_id = v_row.test_id AND developer_id = v_row.developer_id;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$fn$;

REVOKE ALL ON FUNCTION public.notify_tester_tip_standard_account_required(uuid,uuid,integer),
  public.notify_developers_tester_tip_payout_ready(uuid)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_tester_tip_standard_account_required(uuid,uuid,integer),
  public.notify_developers_tester_tip_payout_ready(uuid)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
