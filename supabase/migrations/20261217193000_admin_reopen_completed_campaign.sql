BEGIN;

CREATE TABLE playtested_studios.admin_campaign_reopen_audits (
  campaign_id uuid PRIMARY KEY REFERENCES public.community_playtests(id) ON DELETE RESTRICT,
  campaign_round_id uuid NOT NULL REFERENCES public.game_campaign_rounds(id) ON DELETE RESTRICT,
  developer_id uuid NOT NULL REFERENCES public.campaign_developer_identities(developer_id) ON DELETE RESTRICT,
  actor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  previous_completed_at timestamptz NOT NULL,
  previous_target_testers integer NOT NULL,
  previous_independent_accepted integer NOT NULL,
  previous_submitted_places integer NOT NULL,
  additional_places integer NOT NULL CHECK (additional_places=2),
  new_target_testers integer NOT NULL CHECK (new_target_testers BETWEEN 2 AND 3),
  reason text NOT NULL CHECK (length(btrim(reason))>=12),
  reopened_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);

ALTER TABLE playtested_studios.admin_campaign_reopen_audits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON playtested_studios.admin_campaign_reopen_audits FROM PUBLIC,anon,authenticated,service_role;

-- A completed campaign remains closed unless one exact, one-use admin audit
-- record authorises resuming this campaign and its existing round.
DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public._playtested_guard_launch()'::regprocedure);
  v_old := $old$    IF OLD.status = 'closed' THEN
      RAISE EXCEPTION 'Closed playtests cannot be edited.';
    END IF;$old$;
  v_new := $new$    IF OLD.status = 'closed' AND NOT (
         NEW.status = 'open'
         AND NEW.completed_at IS NULL
         AND NEW.campaign_round_id = OLD.campaign_round_id
         AND EXISTS (
           SELECT 1
           FROM playtested_studios.admin_campaign_reopen_audits a
           JOIN public.profiles actor ON actor.id = a.actor_id AND actor.role = 'admin'
           WHERE a.campaign_id = OLD.id
             AND a.campaign_round_id = OLD.campaign_round_id
             AND a.actor_id = auth.uid()
             AND a.previous_completed_at = OLD.completed_at
             AND a.new_target_testers = NEW.target_testers
             AND a.consumed_at IS NULL
             AND a.expires_at > clock_timestamp()
         )
       ) THEN
      RAISE EXCEPTION 'Closed playtests cannot be edited.';
    END IF;$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not locate closed-campaign launch guard.';
  END IF;
  EXECUTE replace(v_def,v_old,v_new);
END
$patch$;

DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('playtested_studios.check_active_game()'::regprocedure);
  v_def := replace(v_def,
    'declare k text; studio uuid; rightful uuid;',
    'declare k text; studio uuid; rightful uuid; authorized_reopen boolean:=false;');

  v_old := $old$  if auth.uid() is not null and auth.uid()<>new.developer_id then raise exception 'Personal campaign ownership required.' using errcode='42501';end if;$old$;
  v_new := $new$  if auth.uid() is not null and auth.uid()<>new.developer_id then
    if tg_op='UPDATE' and old.status='closed' and new.status='open'
       and new.completed_at is null then
      select exists(
        select 1
        from playtested_studios.admin_campaign_reopen_audits a
        join public.profiles actor on actor.id=a.actor_id and actor.role='admin'
        join public.game_campaign_rounds r on r.id=a.campaign_round_id
        where a.campaign_id=new.id
          and a.campaign_round_id=new.campaign_round_id
          and a.actor_id=auth.uid()
          and a.developer_id=new.developer_id
          and a.previous_completed_at=old.completed_at
          and a.new_target_testers=new.target_testers
          and a.consumed_at is null
          and a.expires_at>clock_timestamp()
          and r.state='completed'
      ) into authorized_reopen;
    end if;
    if not authorized_reopen then
      raise exception 'Personal campaign ownership required.' using errcode='42501';
    end if;
  end if;$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not locate personal campaign ownership guard.';
  END IF;
  v_def := replace(v_def,v_old,v_new);
  IF position('authorized_reopen boolean' IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not add reopen authorization state.';
  END IF;
  EXECUTE v_def;
END
$patch$;

DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public._assign_campaign_round()'::regprocedure);
  v_old := $old$    if new.status<>'closed' and (select state from public.game_campaign_rounds where id=rid)
         in ('completed','cancelled','closed_unclassified') then
      raise exception 'A completed or cancelled campaign round cannot be reopened.';
    end if;$old$;
  v_new := $new$    if new.status<>'closed' and (select state from public.game_campaign_rounds where id=rid)
         in ('completed','cancelled','closed_unclassified') then
      if not (
        (select state from public.game_campaign_rounds where id=rid)='completed'
        and old.status='closed'
        and new.status='open'
        and new.completed_at is null
        and exists (
          select 1
          from playtested_studios.admin_campaign_reopen_audits a
          join public.profiles actor on actor.id=a.actor_id and actor.role='admin'
          where a.campaign_id=old.id
            and a.campaign_round_id=new.campaign_round_id
            and a.actor_id=auth.uid()
            and a.previous_completed_at=old.completed_at
            and a.new_target_testers=new.target_testers
            and a.consumed_at is null
            and a.expires_at>clock_timestamp()
        )
      ) then
        raise exception 'A completed or cancelled campaign round cannot be reopened.';
      end if;
    end if;$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not locate campaign round reopening guard.';
  END IF;
  EXECUTE replace(v_def,v_old,v_new);
END
$patch$;

DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public._guard_campaign_round_identity()'::regprocedure);
  v_old := $old$  if old.state in ('completed','cancelled') and new.state is distinct from old.state then
    raise exception 'Completed and cancelled campaign rounds are terminal.';
  end if;$old$;
  v_new := $new$  if old.state in ('completed','cancelled') and new.state is distinct from old.state then
    if not (
      old.state='completed'
      and new.state='campaign_created'
      and exists (
        select 1
        from playtested_studios.admin_campaign_reopen_audits a
        join public.profiles actor on actor.id=a.actor_id and actor.role='admin'
        where a.campaign_round_id=old.id
          and a.actor_id=auth.uid()
          and a.consumed_at is null
          and a.expires_at>clock_timestamp()
      )
    ) then
      raise exception 'Completed and cancelled campaign rounds are terminal.';
    end if;
  end if;$new$;
  IF position(v_old IN v_def)=0 THEN
    RAISE EXCEPTION 'Could not locate terminal campaign-round guard.';
  END IF;
  EXECUTE replace(v_def,v_old,v_new);
END
$patch$;

-- A developer's own conflicted test is not an independently claimable Tester
-- Hub place. This keeps the existing self-test from occupying one of the two
-- new independent places when the same campaign resumes.
CREATE OR REPLACE FUNCTION public.campaign_places(p_id uuid)
 RETURNS TABLE(submitted integer, testing integer, available integer)
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
 with campaign as materialized (
   select c as row_data
   from public.community_playtests c
   where c.id=p_id
 ), occupied as materialized (
   -- A developer's own conflicted test is not a genuine Tester Hub place.
   select t.*,
     public._feedback_report_holds_place(
       t.id,t.status,t.review_outcome,t.reservation_expires_at,t.replacement_at
     ) holds
   from public.community_game_tests t
   cross join campaign c
   where t.playtest_id=p_id
     and (
       not exists (
         select 1 from playtested_studios.admin_campaign_reopen_audits a
         where a.campaign_id=p_id
       )
       or not playtested_studios.has_test_conflict(
         c.row_data,coalesce(t.submission_id,t.legacy_submission_id),t.tester_id
       )
     )
 ), counts as (
   select count(*) filter(where holds and status in('submitted','reviewed'))::integer submitted,
          count(*) filter(where holds and status in('claimed','in_progress'))::integer testing,
          count(*) filter(where holds)::integer total
   from occupied
 ), invites as (
   select count(*)::integer total
   from public.tester_campaign_invitations i
   cross join campaign c
   where i.campaign_id=p_id and (
     (i.status='pending' and (i.expires_at is null or i.expires_at>clock_timestamp()))
     or (i.status='accepted' and i.participation_id is null)
   )
     and (
       not exists (
         select 1 from playtested_studios.admin_campaign_reopen_audits a
         where a.campaign_id=p_id
       )
       or not playtested_studios.has_test_conflict(c.row_data,(c.row_data).submission_id,i.tester_id)
     )
     and not exists(
       select 1 from public.community_game_tests t
       where t.playtest_id=i.campaign_id and t.tester_id=i.tester_id
         and public._feedback_report_holds_place(t.id,t.status,t.review_outcome,t.reservation_expires_at,t.replacement_at)
     )
 )
 select counts.submitted,counts.testing,
   greatest(0,coalesce((select (row_data).target_testers from campaign),0)-counts.total-invites.total)
 from counts cross join invites;
$function$;

DO $patch$
DECLARE
  v_def text;
  v_old text;
  v_new text;
BEGIN
  v_def := pg_get_functiondef('public.get_discoverable_community_test_games()'::regprocedure);

  v_old := $old$'published_at',coalesce(c.published_at,c.created_at),$old$;
  v_new := $new$'published_at',coalesce(reopened.reopened_at,c.published_at,c.created_at),$new$;
  IF position(v_old IN v_def)=0 THEN RAISE EXCEPTION 'Could not locate Tester Hub listing timestamp.'; END IF;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$coalesce(c.published_at,c.created_at) published_at,$old$;
  v_new := $new$coalesce(reopened.reopened_at,c.published_at,c.created_at) published_at,$new$;
  IF position(v_old IN v_def)=0 THEN RAISE EXCEPTION 'Could not locate Tester Hub ordering timestamp.'; END IF;
  v_def := replace(v_def,v_old,v_new);

  v_old := $old$left join public.game_submissions s on s.id=c.submission_id
   where not public.m26_testing_hidden(c.id,auth.uid())$old$;
  v_new := $new$left join public.game_submissions s on s.id=c.submission_id
   left join playtested_studios.admin_campaign_reopen_audits reopened on reopened.campaign_id=c.id
   where not public.m26_testing_hidden(c.id,auth.uid())$new$;
  IF position(v_old IN v_def)=0 THEN RAISE EXCEPTION 'Could not attach Tester Hub reopen ordering record.'; END IF;
  EXECUTE replace(v_def,v_old,v_new);
END
$patch$;

CREATE OR REPLACE FUNCTION public.admin_reopen_completed_campaign(
  p_campaign_id uuid,
  p_reason text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  campaign public.community_playtests%rowtype;
  campaign_round public.game_campaign_rounds%rowtype;
  v_round_key text;
  v_launch_key text;
  v_scope text;
  v_submitted integer;
  v_testing integer;
  v_available integer;
  v_independent_accepted integer;
  v_new_target integer;
  v_reopened_at timestamptz;
  result_campaign public.community_playtests%rowtype;
  result_places record;
BEGIN
  IF auth.uid() IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id=auth.uid() AND p.role='admin'
  ) THEN
    RAISE EXCEPTION 'Admin access required.' USING errcode='42501';
  END IF;

  IF nullif(btrim(p_reason),'') IS NULL OR length(btrim(p_reason))<12 THEN
    RAISE EXCEPTION 'Provide an audit reason of at least 12 characters.';
  END IF;

  SELECT * INTO campaign FROM public.community_playtests WHERE id=p_campaign_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Campaign not found.'; END IF;

  v_round_key:=public._campaign_round_key(campaign.imported_game_id,campaign.approved_game_id,campaign.submission_id);
  v_launch_key:=playtested_studios.identity(campaign.imported_game_id,campaign.approved_game_id,campaign.submission_id);
  IF v_round_key IS NULL OR v_launch_key IS NULL THEN
    RAISE EXCEPTION 'Campaign game identity is unavailable.';
  END IF;

  -- Match the lock sequence used by the campaign guard and round allocator.
  PERFORM pg_advisory_xact_lock(hashtextextended('playtested:developer:'||campaign.developer_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('playtested:canonical:'||v_launch_key,0));
  v_scope:='playtested:'||v_round_key;
  PERFORM pg_advisory_xact_lock(hashtextextended(v_scope,0));
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'playtested:campaign-sequence:'||campaign.developer_id::text||':'||v_round_key,0
  ));
  PERFORM pg_advisory_xact_lock(hashtextextended('playtested:capacity:'||campaign.id::text,0));

  SELECT * INTO campaign FROM public.community_playtests WHERE id=p_campaign_id FOR UPDATE;
  SELECT * INTO campaign_round FROM public.game_campaign_rounds WHERE id=campaign.campaign_round_id FOR UPDATE;

  IF campaign.status<>'closed' OR campaign.completed_at IS NULL OR campaign_round.state<>'completed' THEN
    RAISE EXCEPTION 'Only a completed campaign and completed round can be resumed.';
  END IF;
  IF campaign_round.developer_id IS DISTINCT FROM campaign.developer_id
     OR campaign_round.game_key IS DISTINCT FROM public._feedback_campaign_game_key(campaign.id) THEN
    RAISE EXCEPTION 'Campaign and round identity do not agree.';
  END IF;
  IF campaign.audience NOT IN ('both','playtested_testers') THEN
    RAISE EXCEPTION 'Only a Tester Hub campaign can be resumed.';
  END IF;
  IF playtested_studios.workspace_for(v_launch_key) IS NOT NULL THEN
    RAISE EXCEPTION 'Use the studio campaign workflow to resume a studio-owned campaign.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.game_submissions s
    WHERE s.id=campaign.submission_id
      AND s.developer_id=campaign.developer_id
      AND s.status='Approved'
  ) THEN
    RAISE EXCEPTION 'The original game submission must remain approved.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.game_developer_links l
    WHERE l.developer_id=campaign.developer_id AND l.submission_id=campaign.submission_id
  ) THEN
    RAISE EXCEPTION 'The original developer ownership link is missing.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM playtested_studios.identity_reviews r
    WHERE r.source_kind='submission' AND r.source_id=campaign.submission_id AND r.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Resolve the game identity review before resuming this campaign.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.community_playtests other
    WHERE other.id<>campaign.id
      AND other.status IN ('draft','open','paused')
      AND playtested_studios.identity(other.imported_game_id,other.approved_game_id,other.submission_id)=v_launch_key
  ) THEN
    RAISE EXCEPTION 'Another campaign for this game is already active.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM playtested_studios.admin_campaign_reopen_audits a
    WHERE a.campaign_id=campaign.id
  ) THEN
    RAISE EXCEPTION 'This campaign has already used its one administrator resume.';
  END IF;

  SELECT count(*)::integer INTO v_independent_accepted
  FROM playtested_studios.independent_game_tests t
  WHERE t.playtest_id=campaign.id
    AND t.replacement_at IS NULL
    AND t.status='reviewed'
    AND t.review_outcome='accepted';

  IF v_independent_accepted<1 THEN
    RAISE EXCEPTION 'At least one accepted independent review is required before resuming.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.tester_campaign_invitations i
    WHERE i.campaign_id=campaign.id
      AND i.campaign_round_id=campaign.campaign_round_id
      AND (
        (i.status='pending' AND (i.expires_at IS NULL OR i.expires_at>clock_timestamp()))
        OR (i.status='accepted' AND i.participation_id IS NULL)
      )
  ) THEN
    RAISE EXCEPTION 'Resolve outstanding tester invitations before resuming.';
  END IF;

  v_new_target:=v_independent_accepted+2;
  IF v_new_target>3 THEN
    RAISE EXCEPTION 'This Free-plan campaign cannot be resumed with two additional places at its current independent review count.';
  END IF;
  v_submitted:=v_independent_accepted;

  INSERT INTO playtested_studios.admin_campaign_reopen_audits(
    campaign_id,campaign_round_id,developer_id,actor_id,
    previous_completed_at,previous_target_testers,
    previous_independent_accepted,previous_submitted_places,
    additional_places,new_target_testers,reason,expires_at
  ) VALUES (
    campaign.id,campaign.campaign_round_id,campaign.developer_id,auth.uid(),
    campaign.completed_at,campaign.target_testers,
    v_independent_accepted,v_submitted,
    2,v_new_target,btrim(p_reason),clock_timestamp()+interval '5 minutes'
  );

  INSERT INTO playtested_studios.campaign_place_grants(campaign_id,place_cap,expires_at,reason)
  VALUES(
    campaign.id,v_new_target,clock_timestamp()+interval '30 days',
    'One-time admin resume of the same campaign: '||btrim(p_reason)
  );

  -- The audit row scopes the place-counting correction to this resumed campaign.
  SELECT submitted,testing,available
  INTO v_submitted,v_testing,v_available
  FROM public.campaign_places(campaign.id);

  IF v_testing<>0 OR v_submitted<>v_independent_accepted OR v_available<>0 THEN
    RAISE EXCEPTION 'Existing independent reports or reservations do not match the expected resume state.';
  END IF;

  UPDATE public.community_playtests
  SET status='open',
      completed_at=NULL,
      target_testers=v_new_target
  WHERE id=campaign.id
  RETURNING * INTO result_campaign;

  UPDATE public.game_campaign_rounds
  SET state='campaign_created',updated_at=clock_timestamp()
  WHERE id=campaign_round.id AND state='completed';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'The completed campaign round could not be resumed.';
  END IF;

  UPDATE playtested_studios.admin_campaign_reopen_audits
  SET consumed_at=clock_timestamp()
  WHERE campaign_id=campaign.id AND actor_id=auth.uid() AND consumed_at IS NULL;

  IF NOT FOUND THEN RAISE EXCEPTION 'The administrator resume grant could not be consumed.'; END IF;

  SELECT submitted,testing,available INTO result_places
  FROM public.campaign_places(campaign.id);

  IF result_campaign.status<>'open'
     OR result_campaign.completed_at IS NOT NULL
     OR result_campaign.campaign_round_id IS DISTINCT FROM campaign_round.id
     OR result_campaign.target_testers<>v_new_target
     OR result_campaign.published_at IS DISTINCT FROM campaign.published_at
     OR result_campaign.tester_hub_started_at IS DISTINCT FROM campaign.tester_hub_started_at
     OR result_places.available<>2 THEN
    RAISE EXCEPTION 'The same campaign did not resume with exactly two available tester places.';
  END IF;

  SELECT reopened_at INTO v_reopened_at
  FROM playtested_studios.admin_campaign_reopen_audits
  WHERE campaign_id=campaign.id;

  RETURN jsonb_build_object(
    'campaign_id',result_campaign.id,
    'campaign_round_id',result_campaign.campaign_round_id,
    'same_campaign',true,
    'same_round',true,
    'status',result_campaign.status,
    'previous_completed_at',campaign.completed_at,
    'reopened_at',v_reopened_at,
    'published_at_preserved',true,
    'tester_hub_started_at_preserved',true,
    'accepted_independent_reports_before',v_independent_accepted,
    'target_testers',result_campaign.target_testers,
    'available_places',result_places.available,
    'admin_actor',auth.uid(),
    'audit_reason',btrim(p_reason)
  );
END
$function$;

REVOKE ALL ON FUNCTION public.admin_reopen_completed_campaign(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.admin_reopen_completed_campaign(uuid,text) TO authenticated;

NOTIFY pgrst,'reload schema';
COMMIT;