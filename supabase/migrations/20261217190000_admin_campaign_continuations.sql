begin;

-- One-use, administrator-authorised continuation of a completed Tester Hub
-- campaign. The original campaign and its feedback remain immutable.
create table playtested_studios.admin_campaign_continuation_grants (
  source_campaign_id uuid primary key
    references public.community_playtests(id) on delete restrict,
  campaign_id uuid not null unique
    references public.community_playtests(id) on delete restrict,
  developer_id uuid not null
    references public.campaign_developer_identities(developer_id) on delete restrict,
  submission_id uuid not null
    references public.game_submissions(id) on delete restrict,
  game_key text not null,
  actor_id uuid not null
    references public.profiles(id) on delete restrict,
  reason text not null check (length(btrim(reason)) >= 12),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  consumed_at timestamptz
);

alter table playtested_studios.admin_campaign_continuation_grants
  enable row level security;

revoke all on playtested_studios.admin_campaign_continuation_grants
  from public, anon, authenticated, service_role;

comment on table playtested_studios.admin_campaign_continuation_grants is
  'Private audit and one-use authorisation for an administrator-created follow-up to a completed Tester Hub campaign.';

-- Preserve the normal launch checks. A valid admin continuation skips only the
-- developer-initiated workspace allowance and same-game Free cooldown. It is
-- audited separately and does not consume or reset the developer's launch quota.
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

  launched:=clock_timestamp();
  select * into usage from playtested_studios.usage_at(workspace,policy,launched);
  if usage.next_at is not null then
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

    if game_ready>launched then
      raise exception 'This game has a Free launch cooldown until %.',game_ready;
    end if;
  end if;

  insert into playtested_studios.launches(campaign_id,scope,game_key,plan,launched_at,actor_id)
  values(c.id,workspace,k,policy.plan,launched,auth.uid());
end
$function$;

create or replace function public.admin_create_campaign_continuation(
  p_source_campaign_id uuid,
  p_reason text
) returns jsonb
language plpgsql security definer set search_path='' as $function$
declare
  source_campaign public.community_playtests%rowtype;
  source_round public.game_campaign_rounds%rowtype;
  submission public.game_submissions%rowtype;
  new_campaign_id uuid:=gen_random_uuid();
  new_round_id uuid;
  game_key text;
  scope_key text;
  latest_sequence integer;
  grant_expiry timestamptz;
  result_campaign public.community_playtests%rowtype;
begin
  if auth.uid() is null or not exists (
    select 1 from public.profiles p where p.id=auth.uid() and p.role='admin'
  ) then
    raise exception 'Admin access required.' using errcode='42501';
  end if;

  if nullif(btrim(p_reason),'') is null or length(btrim(p_reason))<12 then
    raise exception 'Provide an audit reason of at least 12 characters.';
  end if;

  select * into source_campaign
  from public.community_playtests
  where id=p_source_campaign_id;

  if not found then
    raise exception 'Source campaign not found.';
  end if;

  scope_key:='playtested:submission:'||source_campaign.submission_id::text;

  -- Keep the same lock order used by ordinary campaign publication.
  perform pg_advisory_xact_lock(hashtextextended('playtested:developer:'||source_campaign.developer_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended(scope_key,0));

  select * into source_campaign
  from public.community_playtests
  where id=p_source_campaign_id
  for update;

  if source_campaign.status<>'closed' or source_campaign.completed_at is null
     or source_campaign.submission_id is null
     or num_nonnulls(source_campaign.imported_game_id,source_campaign.approved_game_id,source_campaign.submission_id)<>1
     or source_campaign.audience not in ('both','playtested_testers') then
    raise exception 'Only a completed Tester Hub campaign for a submitted game can receive a follow-up round.';
  end if;

  game_key:=public._feedback_campaign_game_key(source_campaign.id);
  if game_key is null then
    raise exception 'The source campaign has no canonical game identity.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(
    'playtested:campaign-sequence:'||source_campaign.developer_id::text||':'||game_key,0
  ));

  select * into source_round
  from public.game_campaign_rounds
  where id=source_campaign.campaign_round_id
  for update;

  if not found or source_round.state<>'completed'
     or source_round.developer_id is distinct from source_campaign.developer_id
     or source_round.game_key is distinct from game_key then
    raise exception 'The source campaign round is not a completed matching round.';
  end if;

  select max(r.sequence_number) into latest_sequence
  from public.game_campaign_rounds r
  where r.developer_id=source_campaign.developer_id and r.game_key=game_key;

  if latest_sequence is distinct from source_round.sequence_number then
    raise exception 'A newer campaign round already exists for this game.';
  end if;

  select * into submission
  from public.game_submissions s
  where s.id=source_campaign.submission_id
    and s.developer_id=source_campaign.developer_id
    and s.status='Approved';

  if not found then
    raise exception 'The source game must remain approved and linked to its original developer account.';
  end if;

  if not exists (
    select 1 from public.profiles p
    join auth.users u on u.id=p.id
    where p.id=source_campaign.developer_id
      and 'developer'=any(p.roles)
      and u.deleted_at is null
      and not coalesce(u.is_anonymous,false)
  ) then
    raise exception 'The original developer account is not active.';
  end if;

  if not exists (
    select 1 from public.game_developer_links l
    where l.developer_id=source_campaign.developer_id
      and l.submission_id=source_campaign.submission_id
  ) then
    raise exception 'The original developer relationship is missing; resolve ownership before continuing.';
  end if;

  if playtested_studios.workspace_for(game_key) is not null then
    raise exception 'This game belongs to a studio workspace; use the studio continuation process.';
  end if;

  if exists (
    select 1 from public.community_playtests c
    where c.developer_id=source_campaign.developer_id
      and c.submission_id=source_campaign.submission_id
      and c.status in ('draft','open','paused')
  ) then
    raise exception 'An active campaign already exists for this game.';
  end if;

  if exists (
    select 1 from playtested_studios.admin_campaign_continuation_grants g
    where g.source_campaign_id=source_campaign.id
  ) then
    raise exception 'This completed campaign has already received its one permitted administrator follow-up.';
  end if;

  if exists (
    select 1 from playtested_studios.identity_reviews r
    where r.source_kind='submission'
      and r.source_id=source_campaign.submission_id
      and r.resolved_at is null
  ) then
    raise exception 'Resolve the outstanding game identity review before publishing a follow-up.';
  end if;

  insert into public.community_playtests(
    id,developer_id,imported_game_id,approved_game_id,submission_id,title,
    access_link,access_type,instructions,focus_areas,audience,target_testers,
    estimated_minutes,release_label,status,published_at,minimum_rank,
    testing_genre,genre_restricted,scheduled_start_at,completed_at,
    tester_tip_budget_available
  ) values (
    new_campaign_id,source_campaign.developer_id,source_campaign.imported_game_id,
    source_campaign.approved_game_id,source_campaign.submission_id,source_campaign.title,
    source_campaign.access_link,source_campaign.access_type,source_campaign.instructions,
    source_campaign.focus_areas,source_campaign.audience,2,
    source_campaign.estimated_minutes,'Follow-up','draft',null,source_campaign.minimum_rank,
    source_campaign.testing_genre,source_campaign.genre_restricted,null,null,false
  )
  returning campaign_round_id into new_round_id;

  grant_expiry:=clock_timestamp()+interval '5 minutes';

  insert into playtested_studios.admin_campaign_continuation_grants(
    source_campaign_id,campaign_id,developer_id,submission_id,game_key,
    actor_id,reason,expires_at
  ) values (
    source_campaign.id,new_campaign_id,source_campaign.developer_id,
    source_campaign.submission_id,game_key,auth.uid(),btrim(p_reason),grant_expiry
  );

  insert into playtested_studios.campaign_place_grants(
    campaign_id,place_cap,expires_at,reason
  ) values (
    new_campaign_id,2,clock_timestamp()+interval '30 days',
    'Administrator-authorised two-place follow-up: '||btrim(p_reason)
  );

  update public.community_playtests
  set status='open'
  where id=new_campaign_id
  returning * into result_campaign;

  if not found or result_campaign.status<>'open'
     or result_campaign.target_testers<>2
     or result_campaign.tester_hub_started_at is null
     or result_campaign.completed_at is not null then
    raise exception 'The follow-up campaign did not publish with exactly two Tester Hub places.';
  end if;

  return jsonb_build_object(
    'campaign_id',result_campaign.id,
    'source_campaign_id',source_campaign.id,
    'campaign_round_id',new_round_id,
    'sequence_number',(select r.sequence_number from public.game_campaign_rounds r where r.id=new_round_id),
    'developer_id',result_campaign.developer_id,
    'title',result_campaign.title,
    'status',result_campaign.status,
    'target_testers',result_campaign.target_testers,
    'tester_hub_started_at',result_campaign.tester_hub_started_at,
    'launch_entitlement_consumed',false,
    'audit_reason',btrim(p_reason)
  );
end
$function$;

revoke all on function public.admin_create_campaign_continuation(uuid,text)
  from public,anon;
grant execute on function public.admin_create_campaign_continuation(uuid,text)
  to authenticated;

notify pgrst,'reload schema';

commit;
