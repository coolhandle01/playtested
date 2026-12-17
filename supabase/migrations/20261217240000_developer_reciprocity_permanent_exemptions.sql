begin;

create table if not exists private.developer_reciprocity_exemptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  reason text not null,
  created_at timestamptz not null default now()
);
alter table private.developer_reciprocity_exemptions enable row level security;
revoke all on private.developer_reciprocity_exemptions from public, anon, authenticated;

-- Voltix Labs' Invent a Gadget: Lab account is permanently excluded from
-- Community reciprocity prompts and paid unlocks. This is a durable exemption,
-- not merely the absence of a test-enrolment row.
insert into private.developer_reciprocity_exemptions(user_id, reason)
values (
  'b6c4022f-30fc-4008-884f-62adcc3e5742'::uuid,
  'Permanent exemption requested for Invent a Gadget: Lab (Voltix Labs).'
)
on conflict (user_id) do update
set reason = excluded.reason;

do $migration$
declare
  definition text;
  revised text;
begin
  -- The status RPC must always return reciprocity disabled for exempt users.
  definition := pg_get_functiondef('public.get_my_developer_reciprocity_status()'::regprocedure);
  revised := replace(
    definition,
    $old$  select a.enabled, a.activated_at into v_enabled, v_activation
  from private.developer_reciprocity_test_accounts a
  where a.user_id = v_user_id;$old$,
    $new$  if exists (
    select 1 from private.developer_reciprocity_exemptions e
    where e.user_id = v_user_id
  ) then
    return query select false, 0::bigint, false, 0::bigint, true, null::timestamptz;
    return;
  end if;

  select a.enabled, a.activated_at into v_enabled, v_activation
  from private.developer_reciprocity_test_accounts a
  where a.user_id = v_user_id;$new$
  );
  if revised = definition then
    raise exception 'Could not add permanent exemption to reciprocity status RPC.';
  end if;
  execute revised;

  -- Exempt users bypass only the reciprocity prompt and its unlock accounting.
  -- Their ordinary developer-plan, admission and launch guards remain intact.
  definition := pg_get_functiondef('private.enforce_developer_reciprocity_publish()'::regprocedure);
  revised := replace(
    definition,
    $old$  select activated_at into v_activation
  from private.developer_reciprocity_test_accounts
  where user_id = v_user_id and enabled = true
  for update;$old$,
    $new$  if exists (
    select 1 from private.developer_reciprocity_exemptions e
    where e.user_id = v_user_id
  ) then
    return new;
  end if;

  select activated_at into v_activation
  from private.developer_reciprocity_test_accounts
  where user_id = v_user_id and enabled = true
  for update;$new$
  );
  if revised = definition then
    raise exception 'Could not add permanent exemption to reciprocity publish trigger.';
  end if;
  execute revised;

  definition := pg_get_functiondef('playtested_studios.first_launch(public.community_playtests,timestamp with time zone)'::regprocedure);
  revised := replace(
    definition,
    $old$  if studio is null and policy.plan='free' then$old$,
    $new$  if studio is null and policy.plan='free'
     and not exists (
       select 1 from private.developer_reciprocity_exemptions e
       where e.user_id = c.developer_id
     ) then$new$
  );
  if revised = definition then
    raise exception 'Could not add permanent exemption to campaign launch accounting.';
  end if;
  execute revised;

  definition := pg_get_functiondef('public.get_playtest_eligibility(uuid,uuid,uuid)'::regprocedure);
  revised := replace(
    definition,
    $old$  from private.developer_reciprocity_test_accounts a
  where a.user_id=auth.uid();$old$,
    $new$  from private.developer_reciprocity_test_accounts a
  where a.user_id=auth.uid()
    and not exists (
      select 1 from private.developer_reciprocity_exemptions e
      where e.user_id=auth.uid()
    );$new$
  );
  if revised = definition then
    raise exception 'Could not add permanent exemption to launch eligibility RPC.';
  end if;
  execute revised;

  definition := pg_get_functiondef('public.create_developer_reciprocity_unlock_payment(uuid)'::regprocedure);
  revised := replace(
    definition,
    $old$  select activated_at into v_activation
  from private.developer_reciprocity_test_accounts
  where user_id = p_user_id and enabled = true
  for update;$old$,
    $new$  if exists (
    select 1 from private.developer_reciprocity_exemptions e
    where e.user_id = p_user_id
  ) then
    raise exception 'Paid campaign unlock is not enabled for this account';
  end if;

  select activated_at into v_activation
  from private.developer_reciprocity_test_accounts
  where user_id = p_user_id and enabled = true
  for update;$new$
  );
  if revised = definition then
    raise exception 'Could not add permanent exemption to paid unlock RPC.';
  end if;
  execute revised;
end
$migration$;

commit;
