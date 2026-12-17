-- Return the stored local currency in every tester-tip history surface.
-- Preserve old GBP records while displaying new USD/CAD/EEA tips accurately.
BEGIN;

DROP FUNCTION IF EXISTS public.get_developer_tester_tip(uuid);
CREATE FUNCTION public.get_developer_tester_tip(p_test_id uuid)
RETURNS TABLE(status text,tip_amount_pence integer,currency text,paid_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.community_game_tests t
    JOIN public.community_playtests c ON c.id=t.playtest_id
    WHERE t.id=p_test_id AND c.developer_id=auth.uid()
  ) THEN
    RAISE EXCEPTION 'Developer access required.';
  END IF;
  RETURN QUERY
  SELECT x.status,x.tip_amount_pence,coalesce(x.currency,'gbp')::text,x.paid_at
  FROM playtested_studios.tester_tips x
  WHERE x.test_id=p_test_id AND x.developer_id=auth.uid() AND x.paid_at IS NOT NULL
  ORDER BY x.created_at DESC LIMIT 1;
END;
$$;

-- Currency totals must remain separate. Summing USD, CAD and GBP minor units
-- into one number would produce a meaningless financial total.
DROP FUNCTION IF EXISTS public.get_my_tester_tip_totals();
CREATE FUNCTION public.get_my_tester_tip_totals()
RETURNS TABLE(currency text,total_tip_amount_pence bigint,tip_count bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $fn$
  SELECT coalesce(x.currency,'gbp')::text,
    coalesce(sum(x.tip_amount_pence),0)::bigint,
    count(*)::bigint
  FROM playtested_studios.tester_tips x
  WHERE x.tester_id=auth.uid() AND x.status='paid' AND x.paid_at IS NOT NULL
  GROUP BY coalesce(x.currency,'gbp')
  ORDER BY coalesce(x.currency,'gbp');
$fn$;

DROP FUNCTION IF EXISTS public.get_my_tester_tip_history();
CREATE FUNCTION public.get_my_tester_tip_history()
RETURNS TABLE(test_id uuid,playtest_id uuid,tip_amount_pence integer,currency text,paid_at timestamptz,game_title text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required.'; END IF;
  RETURN QUERY
  SELECT x.test_id,x.playtest_id,x.tip_amount_pence,coalesce(x.currency,'gbp')::text,x.paid_at,
    coalesce(nullif(btrim(c.title),''),'Previously tested game')
  FROM playtested_studios.tester_tips x
  JOIN public.community_playtests c ON c.id=x.playtest_id
  WHERE x.tester_id=auth.uid() AND x.paid_at IS NOT NULL
  ORDER BY x.paid_at DESC,x.id DESC;
END;
$$;

DROP FUNCTION IF EXISTS public.get_admin_tester_tip_history(uuid[]);
CREATE FUNCTION public.get_admin_tester_tip_history(p_test_ids uuid[])
RETURNS TABLE(test_id uuid,tip_amount_pence integer,currency text,paid_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id=auth.uid() AND role='admin'
  ) THEN RAISE EXCEPTION 'Administrator access required.'; END IF;
  IF p_test_ids IS NULL OR cardinality(p_test_ids)>500 THEN
    RAISE EXCEPTION 'Invalid review selection.';
  END IF;
  RETURN QUERY
  SELECT x.test_id,x.tip_amount_pence,coalesce(x.currency,'gbp')::text,x.paid_at
  FROM playtested_studios.tester_tips x
  WHERE x.test_id=ANY(p_test_ids) AND x.paid_at IS NOT NULL
  ORDER BY x.paid_at DESC;
END;
$$;

-- Keep the in-app notification title in the currency actually charged.
CREATE OR REPLACE FUNCTION public._notify_paid_tester_tip()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_title text;
  v_amount text;
  v_currency text;
BEGIN
  IF OLD.status IS DISTINCT FROM 'paid' AND NEW.status = 'paid' THEN
    SELECT coalesce(nullif(btrim(c.title),''),'a game')
      INTO v_title FROM public.community_playtests c WHERE c.id=NEW.playtest_id;
    v_currency := lower(coalesce(nullif(btrim(NEW.currency),''),'gbp'));
    v_amount := CASE WHEN v_currency='gbp'
      THEN '£' || to_char(NEW.tip_amount_pence / 100.0,'FM999990.00')
      ELSE upper(v_currency) || ' ' || to_char(NEW.tip_amount_pence / 100.0,'FM999990.00')
    END;
    PERFORM public._create_notification(
      NEW.tester_id,'tester_tip_received',
      v_amount || ' tip received!',
      'A developer has sent you a thank-you tip for your accepted feedback on ' || coalesce(v_title,'a game') || '.',
      '/tester#testing-activity-' || NEW.test_id::text,
      'playtest',NEW.playtest_id,'tester-tip:paid:' || NEW.id::text
    );
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.get_developer_tester_tip(uuid),
  public.get_my_tester_tip_totals(),
  public.get_my_tester_tip_history(),
  public.get_admin_tester_tip_history(uuid[]),
  public._notify_paid_tester_tip()
FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.get_developer_tester_tip(uuid),
  public.get_my_tester_tip_totals(),
  public.get_my_tester_tip_history(),
  public.get_admin_tester_tip_history(uuid[])
TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;
