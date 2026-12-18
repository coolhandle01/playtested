begin;

-- The original table name is retained for compatibility with existing RPCs.
-- It now acts as the per-developer activation registry for the public
-- Community Reciprocity rollout, rather than a single-account test allowlist.
create or replace function private.sync_developer_reciprocity_profile_activation()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $function$
declare
  v_is_developer boolean;
begin
  v_is_developer := coalesce(new.role = 'developer', false)
    or coalesce('developer' = any(new.roles), false);

  if exists (
    select 1
    from private.developer_reciprocity_exemptions e
    where e.user_id = new.id
  ) then
    update private.developer_reciprocity_test_accounts
    set enabled = false
    where user_id = new.id;
    return new;
  end if;

  if v_is_developer then
    insert into private.developer_reciprocity_test_accounts (
      user_id, activated_at, enabled
    )
    values (new.id, clock_timestamp(), true)
    on conflict (user_id) do update
      set enabled = true;
    -- Preserve activated_at on existing accounts. Changing a display name,
    -- adding the Tester role, or restoring Developer access must not reset
    -- the account's free launch or qualifying-action history.
  else
    update private.developer_reciprocity_test_accounts
    set enabled = false
    where user_id = new.id
      and enabled = true;
  end if;

  return new;
end;
$function$;

revoke all on function private.sync_developer_reciprocity_profile_activation()
  from public, anon, authenticated;

drop trigger if exists profiles_developer_reciprocity_activation
  on public.profiles;

create trigger profiles_developer_reciprocity_activation
  after insert or update of role, roles
  on public.profiles
  for each row
  execute function private.sync_developer_reciprocity_profile_activation();

-- Activate existing Developer accounts at the rollout boundary. Existing
-- activation timestamps (including the administrator's preview account)
-- are deliberately preserved, and permanent exemptions remain excluded.
insert into private.developer_reciprocity_test_accounts (
  user_id, activated_at, enabled
)
select p.id, clock_timestamp(), true
from public.profiles p
where (
    p.role = 'developer'
    or coalesce('developer' = any(p.roles), false)
  )
  and not exists (
    select 1
    from private.developer_reciprocity_exemptions e
    where e.user_id = p.id
  )
on conflict (user_id) do update
  set enabled = true;

-- Keep Studio launch allowances independent from personal reciprocity.
-- Studio campaigns continue to be governed by their shared workspace policy.
do $migration$
declare
  definition text;
  revised text;
begin
  definition := pg_get_functiondef('private.enforce_developer_reciprocity_publish()'::regprocedure);
  revised := replace(
    definition,
    E'begin\n  if tg_op = \'INSERT\' then',
    E'begin\n  if new.studio_link_id is not null then return new; end if;\n  if tg_op = \'INSERT\' then'
  );
  if revised = definition then
    raise exception 'Could not preserve Studio campaign allowance in the reciprocity publish trigger.';
  end if;
  execute revised;

  -- Eligibility must expose the already-free first personal launch even when
  -- the account had exhausted its ordinary Free rolling allowance before
  -- activation. Do not bypass listing admission, active-playtest checks,
  -- Studio allowances, or the canonical game's 30-day launch cooldown.
  definition := pg_get_functiondef('public.get_playtest_eligibility(uuid,uuid,uuid)'::regprocedure);
  revised := replace(
    definition,
    'reciprocity_credit_available boolean := false; begin',
    'reciprocity_credit_available boolean := false; reciprocity_first_free boolean := false; begin'
  );
  if revised = definition then
    raise exception 'Could not add the reciprocity first-free launch state.';
  end if;

  definition := revised;
  revised := replace(
    definition,
    E'  if reciprocity_credit_available then\n    r.tester_hub_eligible:=true;\n    r.tester_hub_reason:=\'One additional campaign unlock is available through community reciprocity.\';',
    E'  select not exists (\n    select 1 from private.developer_reciprocity_launches l\n    where l.user_id=auth.uid() and l.launched_at>=reciprocity_activation\n  ) into reciprocity_first_free;\n\n  if reciprocity_first_free\n     and r.tester_hub_reason is distinct from \'This canonical game is in its 30-day Free launch cooldown.\' then\n    r.tester_hub_eligible:=true;\n    r.tester_hub_reason:=\'Your first campaign after activation is free.\';\n    r.next_tester_hub_at:=null;\n  elsif reciprocity_credit_available then\n    r.tester_hub_eligible:=true;\n    r.tester_hub_reason:=\'One additional campaign unlock is available through community reciprocity.\';'
  );
  if revised = definition then
    raise exception 'Could not add reciprocity first-free launch eligibility.';
  end if;

  execute revised;
end
$migration$;

comment on table private.developer_reciprocity_test_accounts is
  'Per-developer Community Reciprocity activation registry. Legacy table name retained for RPC compatibility.';

notify pgrst, 'reload schema';
commit;
