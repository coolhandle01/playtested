BEGIN;

-- The first discovery branch returns claimable Tester Hub campaigns. Use the
-- one-time resume timestamp there as well as in the restricted-campaign branch,
-- while leaving the original campaign publication timestamp untouched.
DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.get_discoverable_community_test_games()'::regprocedure);

  v_old := $old$'published_at',coalesce(c.published_at,c.created_at,s.submitted_at),$old$;
  v_new := $new$'published_at',coalesce(reopened.reopened_at,c.published_at,c.created_at,s.submitted_at),$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not locate claimable discovery display timestamp.';
  END IF;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$coalesce(c.published_at,c.created_at,s.submitted_at) published_at,$old$;
  v_new := $new$coalesce(reopened.reopened_at,c.published_at,c.created_at,s.submitted_at) published_at,$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not locate claimable discovery ordering timestamp.';
  END IF;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$left join public.community_playtests c on c.id=g.submission_id
   left join public.game_submissions s on s.id=g.submission_id$old$;
  v_new := $new$left join public.community_playtests c on c.id=g.submission_id
   left join playtested_studios.admin_campaign_reopen_audits reopened on reopened.campaign_id=c.id
   left join public.game_submissions s on s.id=g.submission_id$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not join the claimable campaign resume timestamp.';
  END IF;

  EXECUTE replace(v_def,v_old,v_new);
END
$patch$;

NOTIFY pgrst,'reload schema';
COMMIT;
