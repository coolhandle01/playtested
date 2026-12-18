import fs from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";

const migration = fs.readFileSync(
  "supabase/migrations/20261218002713_developer_reciprocity_public_rollout.sql",
  "utf8",
);
const repairMigration = fs.readFileSync(
  "supabase/migrations/20261218130000_fix_reciprocity_studio_publish_guard.sql",
  "utf8",
);
const checkoutRoute = fs.readFileSync(
  "app/api/developer-reciprocity/checkout/route.ts",
  "utf8",
);

const ids = {
  admin: "71000000-0000-4000-8000-000000000001",
  developerByRole: "71000000-0000-4000-8000-000000000002",
  developerByRoles: "71000000-0000-4000-8000-000000000003",
  exemptDeveloper: "71000000-0000-4000-8000-000000000004",
  testerOnly: "71000000-0000-4000-8000-000000000005",
  futureDeveloper: "71000000-0000-4000-8000-000000000006",
  promotedDeveloper: "71000000-0000-4000-8000-000000000007",
};

const db = new PGlite();

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema private;

    create table auth.users (
      id uuid primary key
    );

    create table public.profiles (
      id uuid primary key references auth.users(id) on delete cascade,
      role text,
      roles text[] not null default array[]::text[],
      created_at timestamptz not null default now()
    );

    create table public.community_playtests (
      id uuid primary key,
      developer_id uuid,
      published_at timestamptz
    );

    create function private.enforce_developer_reciprocity_publish()
    returns trigger
    language plpgsql
    as $function$
begin
  -- Existing Studio campaigns are recognised through the canonical
  -- playtested_studios.games -> game_developer_links relationship.
  if new.studio_link_id is not null then return new; end if;
  if tg_op = 'INSERT' then
    if new.published_at is null then return new; end if;
  else
    if old.published_at is not null or new.published_at is null then return new; end if;
  end if;
  return new;
end;
    $function$;

    create function public.get_playtest_eligibility(
      p_imported_game_id uuid,
      p_approved_game_id uuid,
      p_submission_id uuid
    )
    returns table (
      tester_hub_eligible boolean,
      tester_hub_reason text,
      next_tester_hub_at timestamptz
    )
    language plpgsql
    as $function$declare reciprocity_credit_available boolean := false; r record; begin
  if reciprocity_credit_available then
    r.tester_hub_eligible:=true;
    r.tester_hub_reason:='One additional campaign unlock is available through community reciprocity.';
    r.next_tester_hub_at:=null;
  end if;
  return query select false, null::text, null::timestamptz;
end;
    $function$;

    create table private.developer_reciprocity_test_accounts (
      user_id uuid primary key references auth.users(id) on delete cascade,
      activated_at timestamptz not null default now(),
      enabled boolean not null default true,
      created_at timestamptz not null default now()
    );

    create table private.developer_reciprocity_exemptions (
      user_id uuid primary key references auth.users(id) on delete cascade,
      reason text not null,
      created_at timestamptz not null default now()
    );

    insert into auth.users(id) values
      ('${ids.admin}'),
      ('${ids.developerByRole}'),
      ('${ids.developerByRoles}'),
      ('${ids.exemptDeveloper}'),
      ('${ids.testerOnly}');

    insert into public.profiles(id,role,roles) values
      ('${ids.admin}','admin',array['developer','tester']),
      ('${ids.developerByRole}','developer',array['player']),
      ('${ids.developerByRoles}','player',array['developer','tester']),
      ('${ids.exemptDeveloper}','developer',array['developer']),
      ('${ids.testerOnly}','player',array['tester']);

    insert into private.developer_reciprocity_test_accounts(user_id,activated_at,enabled)
    values ('${ids.admin}','2026-12-17 20:44:06+00',true);

    insert into private.developer_reciprocity_exemptions(user_id,reason)
    values ('${ids.exemptDeveloper}','Permanent internal test exemption');
  `);

  await db.exec(migration);
  await db.exec(repairMigration);

  const publishGuard = (await db.query(
    "select pg_get_functiondef('private.enforce_developer_reciprocity_publish()'::regprocedure) as definition"
  )).rows[0].definition;
  assert.ok(!publishGuard.includes("new.studio_link_id"),
    "The publish guard must not reference a non-existent community_playtests column");
  assert.ok(publishGuard.includes("playtested_studios.games"),
    "Studio campaigns are identified through the canonical Studio game relationship");
  assert.ok(!publishGuard.toLowerCase().includes("if new.studio_link_id is not null"),
    "The corrective migration removes the invalid column reference");
  assert.ok(!checkoutRoute.includes('.select("studio_link_id'),
    "Checkout must not select a non-existent studio_link_id column");
  assert.ok(checkoutRoute.includes('.select("imported_game_id, approved_game_id, submission_id, status")'),
    "Checkout compares active campaigns using real canonical game identity columns");
  const eligibilityGuard = (await db.query(
    "select pg_get_functiondef('public.get_playtest_eligibility(uuid,uuid,uuid)'::regprocedure) as definition"
  )).rows[0].definition;
  assert.ok(eligibilityGuard.includes("reciprocity_first_free"),
    "The first-free reciprocity launch is surfaced in eligibility");
  assert.ok(eligibilityGuard.includes("Your first campaign after activation is free."),
    "The first campaign is available independently of the ordinary Free rolling allowance");
  assert.ok(eligibilityGuard.includes("This canonical game is in its 30-day Free launch cooldown."),
    "The same-game cooldown is not overridden");

  const activated = await db.query(`
    select user_id,enabled,activated_at
    from private.developer_reciprocity_test_accounts
    order by user_id
  `);
  const byId = new Map(activated.rows.map(row => [row.user_id, row]));

  assert.equal(byId.size, 3, "Existing non-exempt developer accounts are activated");
  assert.equal(byId.get(ids.admin).enabled, true);
  assert.equal(
    new Date(byId.get(ids.admin).activated_at).toISOString(),
    "2026-12-17T20:44:06.000Z",
    "The existing admin activation date is not reset",
  );
  assert.equal(byId.get(ids.developerByRole).enabled, true);
  assert.equal(byId.get(ids.developerByRoles).enabled, true);
  assert.equal(byId.has(ids.exemptDeveloper), false, "Permanent exemptions remain excluded");
  assert.equal(byId.has(ids.testerOnly), false, "Tester-only accounts are not activated");

  await db.exec(`
    insert into auth.users(id) values ('${ids.futureDeveloper}');
    insert into public.profiles(id,role,roles)
    values ('${ids.futureDeveloper}','player',array['developer','tester']);
  `);
  let future = (await db.query(
    "select enabled,activated_at from private.developer_reciprocity_test_accounts where user_id=$1",
    [ids.futureDeveloper],
  )).rows[0];
  assert.equal(future.enabled, true, "A future developer profile is activated automatically");
  assert.ok(future.activated_at);

  await db.exec(`
    insert into auth.users(id) values ('${ids.promotedDeveloper}');
    insert into public.profiles(id,role,roles)
    values ('${ids.promotedDeveloper}','player',array['tester']);
    update public.profiles
      set role='developer',roles=array['developer','tester']
      where id='${ids.promotedDeveloper}';
  `);
  const promoted = (await db.query(
    "select enabled from private.developer_reciprocity_test_accounts where user_id=$1",
    [ids.promotedDeveloper],
  )).rows[0];
  assert.equal(promoted.enabled, true, "Adding Developer to an existing profile activates reciprocity");

  await db.exec(`
    update public.profiles
      set role='player',roles=array['tester']
      where id='${ids.promotedDeveloper}';
  `);
  const disabled = (await db.query(
    "select enabled from private.developer_reciprocity_test_accounts where user_id=$1",
    [ids.promotedDeveloper],
  )).rows[0];
  assert.equal(disabled.enabled, false, "Removing Developer access disables reciprocity without deleting history");

  console.log("PASS public reciprocity rollout: existing developers, future developer profiles, admin activation preservation, tester-only exclusions and permanent exemptions.");
} finally {
  await db.close();
}
