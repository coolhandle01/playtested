import fs from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";

const migration = fs.readFileSync(
  "supabase/migrations/20261218011500_developer_reciprocity_public_rollout.sql",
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
