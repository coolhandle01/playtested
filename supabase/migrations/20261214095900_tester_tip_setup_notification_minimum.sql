-- Keep payout-setup waitlist validation aligned with the £3 public tip minimum.
BEGIN;

ALTER TABLE playtested_studios.tester_tip_payout_setup_waitlist
  DROP CONSTRAINT IF EXISTS tester_tip_payout_setup_waitlist_tip_amount_pence_check;
ALTER TABLE playtested_studios.tester_tip_payout_setup_waitlist
  ADD CONSTRAINT tester_tip_payout_setup_waitlist_tip_amount_pence_check
  CHECK (tip_amount_pence BETWEEN 300 AND 3000);

CREATE OR REPLACE FUNCTION public.notify_tester_tip_payout_setup_required(
  p_test_id uuid,
  p_developer_id uuid,
  p_tip_amount_pence integer
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
DECLARE
  v_test public.community_game_tests%rowtype;
  v_campaign public.community_playtests%rowtype;
  v_amount text;
  v_admin uuid;
  v_key text;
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

  v_amount := '£' || to_char(p_tip_amount_pence::numeric / 100, 'FM999990.00');

  INSERT INTO playtested_studios.tester_tip_payout_setup_waitlist(
    test_id, developer_id, tester_id, tip_amount_pence, notified_ready_at
  ) VALUES (p_test_id, p_developer_id, v_test.tester_id, p_tip_amount_pence, NULL)
  ON CONFLICT (test_id, developer_id) DO UPDATE
    SET tip_amount_pence = EXCLUDED.tip_amount_pence,
        notified_ready_at = NULL
    WHERE playtested_studios.tester_tip_payout_setup_waitlist.notified_ready_at IS NULL;

  v_key := 'tester-tip-payout-setup:' || p_test_id::text || ':' || p_developer_id::text;
  INSERT INTO public.notification_delivery_keys(recipient_id, dedupe_key)
  VALUES (v_test.tester_id, v_key) ON CONFLICT DO NOTHING;

  IF FOUND THEN
    INSERT INTO public.notifications(
      recipient_id, kind, title, message, href, entity_type, entity_id, dedupe_key
    ) VALUES (
      v_test.tester_id, 'tester_tip_setup_required', 'Set up Stripe to receive your tip',
      coalesce(nullif(btrim(v_campaign.title), ''), 'Your game') ||
        ' has tried to send you a ' || v_amount ||
        ' tip, but you have not completed Stripe payout setup yet. Go to Account to set it up.',
      '/account#tester-payouts', 'playtest', v_campaign.id, v_key
    ) ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;

  FOR v_admin IN SELECT id FROM public.profiles WHERE role = 'admin' LOOP
    v_key := 'admin-tester-tip-payout-setup:' || p_test_id::text || ':' ||
      p_developer_id::text || ':' || v_admin::text;
    INSERT INTO public.notification_delivery_keys(recipient_id, dedupe_key)
    VALUES (v_admin, v_key) ON CONFLICT DO NOTHING;
    IF FOUND THEN
      INSERT INTO public.notifications(
        recipient_id, kind, title, message, href, entity_type, entity_id, dedupe_key
      ) VALUES (
        v_admin, 'admin_tester_tip_setup_required', 'Tester cannot receive a tip yet',
        coalesce(nullif(btrim(v_campaign.title), ''), 'A game') ||
          ': a developer attempted a ' || v_amount ||
          ' tester tip, but the tester has not connected Stripe payouts.',
        '/admin/submissions', 'playtest', v_campaign.id, v_key
      ) ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
    END IF;
  END LOOP;
END;
$fn$;

REVOKE ALL ON FUNCTION public.notify_tester_tip_payout_setup_required(uuid,uuid,integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notify_tester_tip_payout_setup_required(uuid,uuid,integer)
  TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
