-- Distinguish legacy Express payout accounts and notify testers that must migrate.
BEGIN;

-- Preserve the existing notification allow-list while adding the migration notice kind.
DO $$
DECLARE
  current_check text;
BEGIN
  SELECT pg_get_expr(conbin, conrelid) INTO current_check
  FROM pg_constraint
  WHERE conrelid = 'public.notifications'::regclass
    AND conname = 'notifications_kind_check';

  IF current_check IS NULL THEN
    RAISE EXCEPTION 'Expected notification kind constraint.';
  END IF;

  ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
  EXECUTE format(
    'ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check CHECK ((%s) OR kind = %L)',
    current_check,
    'tester_tip_standard_account_required'
  );
END
$$;

CREATE OR REPLACE FUNCTION public.tester_tip_has_legacy_express_account(p_tester_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT EXISTS (
    SELECT 1
    FROM playtested_studios.tester_stripe_accounts AS a
    WHERE a.tester_id = p_tester_id
      AND a.merchant_stripe_account_id IS NOT NULL
  );
$fn$;

CREATE OR REPLACE FUNCTION public.notify_tester_tip_standard_account_required(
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
  v_key text;
  v_has_legacy_express boolean;
BEGIN
  IF p_test_id IS NULL OR p_developer_id IS NULL
     OR p_tip_amount_pence IS NULL OR p_tip_amount_pence NOT BETWEEN 300 AND 3000 THEN
    RAISE EXCEPTION 'Invalid tester tip payout notification details.';
  END IF;

  SELECT * INTO v_test
  FROM public.community_game_tests
  WHERE id = p_test_id;

  IF NOT FOUND OR v_test.status IS DISTINCT FROM 'reviewed'
     OR v_test.review_outcome IS DISTINCT FROM 'accepted'
     OR v_test.replacement_at IS NOT NULL
     OR v_test.feedback_usefulness IS DISTINCT FROM 'useful' THEN
    RAISE EXCEPTION 'The feedback is not eligible for a tester tip.';
  END IF;

  SELECT * INTO v_campaign
  FROM public.community_playtests
  WHERE id = v_test.playtest_id;

  IF NOT FOUND OR v_campaign.developer_id IS DISTINCT FROM p_developer_id
     OR v_test.tester_id IS NULL OR v_test.tester_id = p_developer_id THEN
    RAISE EXCEPTION 'The developer does not own this tip recipient.';
  END IF;

  v_has_legacy_express := public.tester_tip_has_legacy_express_account(v_test.tester_id);
  IF NOT EXISTS (
    SELECT 1
    FROM playtested_studios.tester_stripe_accounts AS a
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

  v_key := 'tester-tip-standard-payout-required:' || p_test_id::text || ':' || p_developer_id::text;

  INSERT INTO public.notification_delivery_keys(recipient_id, dedupe_key)
  VALUES (v_test.tester_id, v_key)
  ON CONFLICT DO NOTHING;

  IF FOUND THEN
    -- A legacy Express account may previously have triggered the developer's
    -- "payout ready" notice. Reset the waitlist only once for this migration
    -- notice so developers are told again when the new Standard account is active.
    UPDATE playtested_studios.tester_tip_payout_setup_waitlist
    SET notified_ready_at = NULL
    WHERE test_id = p_test_id AND developer_id = p_developer_id;

    INSERT INTO public.notifications(
      recipient_id, kind, title, message, href, entity_type, entity_id, dedupe_key
    ) VALUES (
      v_test.tester_id,
      'tester_tip_standard_account_required',
      'Update your Stripe payout account',
      coalesce(nullif(btrim(v_campaign.title), ''), 'Your game') ||
        ' has tried to send you a ' || v_amount || ' tip. ' ||
        CASE WHEN v_has_legacy_express THEN
          'Your existing Stripe Express account cannot receive new tips through Playtested. '
        ELSE
          'Your new Stripe payout account is not yet ready to receive tips. '
        END ||
        'Please complete the secure Stripe payout setup in Account.',
      '/account#tester-payouts',
      'playtest',
      v_campaign.id,
      v_key
    )
    ON CONFLICT (recipient_id, dedupe_key) WHERE dedupe_key IS NOT NULL DO NOTHING;
  END IF;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_has_legacy_express_account(uuid),
  public.notify_tester_tip_standard_account_required(uuid,uuid,integer)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_has_legacy_express_account(uuid),
  public.notify_tester_tip_standard_account_required(uuid,uuid,integer)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
