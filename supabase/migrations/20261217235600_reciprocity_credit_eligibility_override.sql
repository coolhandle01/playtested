begin;

-- Keep the dashboard eligibility RPC consistent with the launch guard:
-- one available reciprocity credit can override only the personal Free-plan
-- rolling quota and same-game cooldown. Listing admission and active-campaign
-- checks continue to apply, and studio allowances are unchanged.
do $migration$
declare
  definition text;
  revised text;
begin
  definition := pg_get_functiondef('public.get_playtest_eligibility(uuid,uuid,uuid)'::regprocedure);

  revised := replace(
    definition,
    'game_ready timestamptz; begin',
    'game_ready timestamptz; reciprocity_enabled boolean := false; reciprocity_activation timestamptz; reciprocity_credit_available boolean := false; begin'
  );
  if revised = definition then
    raise exception 'Could not add reciprocity eligibility state to get_playtest_eligibility.';
  end if;

  definition := revised;
  revised := replace(
    definition,
    ' return query select r.has_active_playtest',
    $body$
 if sid is null
    and policy.plan='free'
    and allowed
    and (not r.has_active_playtest or r.active_playtest_status='draft') then
  select a.enabled,a.activated_at
    into reciprocity_enabled,reciprocity_activation
  from private.developer_reciprocity_test_accounts a
  where a.user_id=auth.uid();

  if reciprocity_enabled and reciprocity_activation is not null then
    perform private.sync_developer_reciprocity_credits(auth.uid());
    select exists(
      select 1
      from private.developer_reciprocity_credits c
      where c.user_id=auth.uid()
        and c.consumed_campaign_id is null
    ) into reciprocity_credit_available;
  end if;

  if reciprocity_credit_available then
    r.tester_hub_eligible:=true;
    r.tester_hub_reason:='One additional campaign unlock is available through community reciprocity.';
    r.next_tester_hub_at:=null;
  end if;
 end if;

 return query select r.has_active_playtest
    $body$
  );
  if revised = definition then
    raise exception 'Could not add reciprocity credit handling to the eligibility return path.';
  end if;

  execute revised;
end
$migration$;

commit;
