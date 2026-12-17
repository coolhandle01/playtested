-- A qualifying reciprocity credit is one additional Free-plan campaign.
-- Keep normal workspace, canonical ownership, identity and three-place checks;
-- waive only the rolling Free-plan launch quota and same-game Free cooldown
-- for the single campaign whose credit the subsequent reciprocity trigger uses.
create or replace function playtested_studios.first_launch(
  c public.community_playtests,
  launched timestamptz
) returns void
language plpgsql security definer set search_path='' as $function$
declare
  k text;
  studio uuid;
  policy public.developer_plan_policy;
  workspace text;
  usage record;
  game_ready timestamptz;
  rightful uuid;
  admin_grant playtested_studios.admin_campaign_continuation_grants%rowtype;
  admin_continuation boolean := false;
  reciprocity_enabled boolean := false;
  reciprocity_activation timestamptz;
  reciprocity_campaign_count bigint := 0;
  reciprocity_credit_id uuid;
  reciprocity_credit_available boolean := false;
begin
  k:=playtested_studios.identity(c.imported_game_id,c.approved_game_id,c.submission_id);
  perform pg_advisory_xact_lock(hashtextextended('playtested:canonical:'||k,0));

  select g.* into admin_grant
  from playtested_studios.admin_campaign_continuation_grants g
  join public.profiles p on p.id=g.actor_id and p.role='admin'
  where g.campaign_id=c.id
    and g.developer_id=c.developer_id
    and g.submission_id=c.submission_id
    and g.game_key=k
    and g.actor_id=auth.uid()
    and g.expires_at>clock_timestamp()
    and g.consumed_at is null
  for update of g;

  admin_continuation:=found;
  studio:=playtested_studios.workspace_for(k);

  if admin_continuation then
    if studio is not null then
      raise exception 'Admin follow-up continuation is restricted to personal developer workspaces.';
    end if;
    if c.submission_id is null or c.target_testers<>2
       or c.audience not in ('both','playtested_testers') then
      raise exception 'The authorised follow-up campaign no longer matches its two-place Tester Hub grant.';
    end if;
    workspace:='personal:'||c.developer_id;
    policy:=public._developer_plan(c.developer_id);
  elsif studio is not null then
    if not exists(select 1 from playtested_studios.studios s
      where s.id=studio and s.owner_id=c.developer_id)
       or (auth.uid() is not null and coalesce(playtested_studios.my_role(studio),'') not in ('owner','editor')) then
      raise exception 'This game belongs to its studio workspace.' using errcode='42501';
    end if;
    if not playtested_studios.studio_enabled(studio) then
      raise exception 'This legacy studio cannot launch campaigns while the owner exceeds their studio limit.';
    end if;
    if auth.uid() is not null and not playtested_studios.is_launch_association(auth.uid(),studio) then
      raise exception 'This legacy studio membership cannot launch campaigns while your account exceeds its studio limit.';
    end if;
    workspace:='studio:'||studio;
    policy:=playtested_studios.studio_policy(studio);
  else
    select l.developer_id into rightful
    from public.game_developer_links l
    where playtested_studios.identity(l.imported_game_id,l.approved_game_id,l.submission_id)=k
    order by l.created_at,l.id limit 1;

    if rightful is distinct from c.developer_id
       or (auth.uid() is not null and auth.uid()<>c.developer_id) then
      raise exception 'Canonical game ownership requires review before a Tester Hub launch.' using errcode='42501';
    end if;
    workspace:='personal:'||c.developer_id;
    policy:=public._developer_plan(c.developer_id);
  end if;

  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'Retry the launch using read committed.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('playtested:launch-workspace:'||workspace,0));

  if admin_continuation then
    -- The campaign publication timestamp is still assigned by the ordinary
    -- launch trigger. Only quota/cooldown accounting is waived for this audit row.
    update playtested_studios.admin_campaign_continuation_grants
    set consumed_at=clock_timestamp()
    where campaign_id=c.id
      and actor_id=auth.uid()
      and consumed_at is null
      and expires_at>clock_timestamp();

    if not found then
      raise exception 'The one-use administrator continuation grant is unavailable or already consumed.';
    end if;
    return;
  end if;

  -- Reciprocity credits are a one-campaign allowance for Free personal
  -- workspaces. The following reciprocity trigger consumes the credit later
  -- in this same INSERT/UPDATE; lock it here so the plan guard can safely
  -- recognise it before applying the base rolling quota and same-game cooldown.
  if studio is null and policy.plan='free' then
    select a.enabled,a.activated_at
      into reciprocity_enabled,reciprocity_activation
    from private.developer_reciprocity_test_accounts a
    where a.user_id=c.developer_id
    for update;

    if reciprocity_enabled and reciprocity_activation is not null then
      select count(*) into reciprocity_campaign_count
      from private.developer_reciprocity_launches l
      where l.user_id=c.developer_id
        and l.launched_at>=reciprocity_activation;

      if reciprocity_campaign_count>0 then
        perform private.sync_developer_reciprocity_credits(c.developer_id);
        select cr.id into reciprocity_credit_id
        from private.developer_reciprocity_credits cr
        where cr.user_id=c.developer_id
          and cr.consumed_campaign_id is null
        order by cr.created_at,cr.id
        limit 1
        for update skip locked;
        reciprocity_credit_available:=found;
      end if;
    end if;
  end if;

  launched:=clock_timestamp();
  select * into usage from playtested_studios.usage_at(workspace,policy,launched);
  if usage.next_at is not null and not reciprocity_credit_available then
    raise exception 'Workspace allowance unavailable until %.',usage.next_at;
  end if;

  if policy.plan='free' then
    if exists(select 1 from playtested_studios.identity_reviews r
      where r.source_kind='submission' and r.resolved_at is null
        and r.source_id in (c.submission_id,c.approved_game_id)) then
      raise exception 'Confirm this game identity with an administrator before a Free launch.';
    end if;
    if c.target_testers>3 then
      raise exception 'Free plan campaigns can reserve up to three accepted tester places.';
    end if;

    select max(l.launched_at)+interval '30 days' into game_ready
    from playtested_studios.launches l
    where playtested_studios.launch_identity(l.campaign_id,l.game_key)=k
      and l.plan='free';

    if game_ready>launched and not reciprocity_credit_available then
      raise exception 'This game has a Free launch cooldown until %.',game_ready;
    end if;
  end if;

  insert into playtested_studios.launches(campaign_id,scope,game_key,plan,launched_at,actor_id)
  values(c.id,workspace,k,policy.plan,launched,auth.uid());
end
$function$;
