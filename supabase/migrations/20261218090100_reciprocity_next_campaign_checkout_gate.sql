begin;

-- A personal Free developer's first post-activation campaign is free.
-- After it has launched, every further campaign must have an earned or paid
-- reciprocity credit. Do not let the ordinary Free rolling allowance make
-- the UI say "eligible" when the final publication guard will reject it.
-- Preserve listing admission, active-playtest and same-game first-launch
-- checks. A paid credit remains available only after that first launch.
do $migration$
declare
  definition text;
  revised text;
  launch_definition text;
  launch_revised text;
  old_block text := $old$
  if reciprocity_first_free
     and r.tester_hub_reason is distinct from 'This canonical game is in its 30-day Free launch cooldown.' then
    r.tester_hub_eligible:=true;
    r.tester_hub_reason:='Your first campaign after activation is free.';
    r.next_tester_hub_at:=null;
  elsif reciprocity_credit_available then
    r.tester_hub_eligible:=true;
    r.tester_hub_reason:='One additional campaign unlock is available through community reciprocity.';
    r.next_tester_hub_at:=null;
  end if;
$old$;
  new_block text := $new$
  if reciprocity_first_free then
    -- The first free launch still respects this canonical game's existing
    -- 30-day cooldown. It is not something the first-free flag can bypass.
    if r.tester_hub_reason is distinct from 'This canonical game is in its 30-day Free launch cooldown.' then
      r.tester_hub_eligible:=true;
      r.tester_hub_reason:='Your first campaign after activation is free.';
      r.next_tester_hub_at:=null;
    end if;
  elsif reciprocity_credit_available then
    r.tester_hub_eligible:=true;
    r.tester_hub_reason:='One additional campaign unlock is available through community reciprocity.';
    r.next_tester_hub_at:=null;
  else
    -- This must take precedence over any unused ordinary Free allowance:
    -- the publication trigger requires a reciprocity credit after campaign 1.
    r.tester_hub_eligible:=false;
    r.tester_hub_reason:='Reciprocity unlock required: your first campaign is free; each campaign after that needs an earned community credit or a one-time paid unlock.';
    r.next_tester_hub_at:=null;
  end if;
$new$;
begin
  definition := pg_get_functiondef('public.get_playtest_eligibility(uuid,uuid,uuid)'::regprocedure);
  revised := replace(definition, old_block, new_block);

  if revised = definition then
    raise exception 'Could not align campaign eligibility with the post-first-campaign reciprocity publish guard.';
  end if;

  execute revised;

  -- The first free campaign after activation must not be stopped by an
  -- ordinary rolling Free-plan allowance exhausted before the rollout.
  -- Keep the same-game cooldown below intact; only an earned/paid credit
  -- can waive that cooldown for a subsequent campaign.
  launch_definition := pg_get_functiondef(
    'playtested_studios.first_launch(public.community_playtests,timestamptz)'::regprocedure
  );

  launch_revised := replace(
    launch_definition,
    'reciprocity_credit_available boolean := false;',
    'reciprocity_credit_available boolean := false; reciprocity_first_free boolean := false;'
  );
  if launch_revised = launch_definition then
    raise exception 'Could not add first-free reciprocity launch state.';
  end if;

  launch_definition := launch_revised;
  launch_revised := replace(
    launch_definition,
    $old_count$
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
$old_count$,
    $new_count$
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
      else
        reciprocity_first_free:=true;
      end if;
$new_count$
  );
  if launch_revised = launch_definition then
    raise exception 'Could not mark the first personal post-activation campaign as free.';
  end if;

  launch_definition := launch_revised;
  launch_revised := replace(
    launch_definition,
    'if usage.next_at is not null and not reciprocity_credit_available then',
    'if usage.next_at is not null and not reciprocity_credit_available and not reciprocity_first_free then'
  );
  if launch_revised = launch_definition then
    raise exception 'Could not exempt the first free campaign from the pre-activation rolling allowance.';
  end if;

  execute launch_revised;
end
$migration$;

notify pgrst, 'reload schema';

commit;
