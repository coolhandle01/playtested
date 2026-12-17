import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  new URL("../supabase/migrations/20261217193000_admin_reopen_completed_campaign.sql", import.meta.url),
  "utf8"
);

assert.match(migration, /begin;[\s\S]*notify pgrst,'reload schema';[\s\S]*commit;/i);
assert.match(migration, /create table playtested_studios\.admin_campaign_reopen_audits/i);
assert.match(migration, /enable row level security[\s\S]*revoke all[\s\S]*from public,anon,authenticated,service_role/i);

const launchPatch = migration.slice(
  migration.indexOf("pg_get_functiondef('public._playtested_guard_launch()'"),
  migration.indexOf("END\n$patch$", migration.indexOf("pg_get_functiondef('public._playtested_guard_launch()'"))
);
assert.match(launchPatch, /OLD\.status = 'closed'/);
assert.match(launchPatch, /NEW\.status = 'open'/);
assert.match(launchPatch, /a\.actor_id = auth\.uid\(\)/);
assert.match(launchPatch, /actor\.role = 'admin'/);
assert.match(launchPatch, /a\.previous_completed_at = OLD\.completed_at/);
assert.match(launchPatch, /a\.consumed_at IS NULL/);
assert.match(launchPatch, /a\.expires_at > clock_timestamp\(\)/);

const identityPatch = migration.slice(
  migration.indexOf("pg_get_functiondef('playtested_studios.check_active_game()'"),
  migration.indexOf("END\n$patch$", migration.indexOf("pg_get_functiondef('playtested_studios.check_active_game()'"))
);
assert.match(identityPatch, /old\.status='closed' and new\.status='open'/);
assert.match(identityPatch, /a\.campaign_id=new\.id/);
assert.match(identityPatch, /r\.state='completed'/);
assert.match(identityPatch, /Personal campaign ownership required/);

const allocatorPatch = migration.slice(
  migration.indexOf("pg_get_functiondef('public._assign_campaign_round()'"),
  migration.indexOf("END\n$patch$", migration.indexOf("pg_get_functiondef('public._assign_campaign_round()'"))
);
assert.match(allocatorPatch, /old\.status='closed'/);
assert.match(allocatorPatch, /new\.status='open'/);
assert.match(allocatorPatch, /admin_campaign_reopen_audits/);
assert.match(allocatorPatch, /A completed or cancelled campaign round cannot be reopened/);

const roundPatch = migration.slice(
  migration.indexOf("pg_get_functiondef('public._guard_campaign_round_identity()'"),
  migration.indexOf("END\n$patch$", migration.indexOf("pg_get_functiondef('public._guard_campaign_round_identity()'"))
);
assert.match(roundPatch, /old\.state='completed'/);
assert.match(roundPatch, /new\.state='campaign_created'/);
assert.match(roundPatch, /a\.campaign_round_id=old\.id/);

const places = migration.slice(
  migration.indexOf("CREATE OR REPLACE FUNCTION public.campaign_places"),
  migration.indexOf("DO $patch$", migration.indexOf("CREATE OR REPLACE FUNCTION public.campaign_places"))
);
assert.match(places, /has_test_conflict/);
assert.match(places, /admin_campaign_reopen_audits/);
assert.match(places, /not exists[\s\S]*admin_campaign_reopen_audits[\s\S]*has_test_conflict/);
assert.match(places, /counts\.submitted/);
assert.match(places, /target_testers/);

const discoveryPatch = migration.slice(
  migration.indexOf("pg_get_functiondef('public.get_discoverable_community_test_games()'"),
  migration.indexOf("END\n$patch$", migration.indexOf("pg_get_functiondef('public.get_discoverable_community_test_games()'"))
);
assert.match(discoveryPatch, /reopened\.reopened_at/);
assert.match(discoveryPatch, /admin_campaign_reopen_audits/);

const resume = migration.slice(
  migration.indexOf("CREATE OR REPLACE FUNCTION public.admin_reopen_completed_campaign"),
  migration.indexOf("REVOKE ALL ON FUNCTION public.admin_reopen_completed_campaign")
);
assert.match(resume, /p\.role='admin'/);
assert.match(resume, /campaign\.status<>'closed'/);
assert.match(resume, /campaign_round\.state<>'completed'/);
assert.match(resume, /playtested_studios\.workspace_for\(v_launch_key\) IS NOT NULL/);
assert.match(resume, /s\.status='Approved'/);
assert.match(resume, /independent_accepted/);
assert.match(resume, /v_new_target:=v_independent_accepted\+2/);
const developerLock = resume.indexOf("playtested:developer:");
const canonicalLock = resume.indexOf("playtested:canonical:");
const scopeLock = resume.indexOf("playtested:'||v_round_key");
const sequenceLock = resume.indexOf("playtested:campaign-sequence:");
assert.ok(developerLock>=0 && canonicalLock>developerLock && scopeLock>canonicalLock && sequenceLock>scopeLock,
  "Resume must follow the campaign trigger lock order.");
assert.match(resume, /v_new_target>3/);
assert.match(resume, /additional_places\s*,\s*new_target_testers/);
assert.match(resume, /INSERT INTO playtested_studios\.campaign_place_grants/);
assert.match(resume, /UPDATE public\.community_playtests[\s\S]*SET status='open',[\s\S]*completed_at=NULL,[\s\S]*target_testers=v_new_target/);
assert.match(resume, /UPDATE public\.game_campaign_rounds[\s\S]*SET state='campaign_created'/);
assert.match(resume, /SET consumed_at=clock_timestamp\(\)/);
assert.match(resume, /result_places\.available<>2/);
assert.match(resume, /result_campaign\.campaign_round_id IS DISTINCT FROM campaign_round\.id/);
assert.match(resume, /result_campaign\.published_at IS DISTINCT FROM campaign\.published_at/);
assert.match(resume, /result_campaign\.tester_hub_started_at IS DISTINCT FROM campaign\.tester_hub_started_at/);
assert.doesNotMatch(resume, /INSERT INTO public\.community_playtests/i);
assert.doesNotMatch(resume, /INSERT INTO public\.game_campaign_rounds/i);
assert.match(migration, /GRANT EXECUTE ON FUNCTION public\.admin_reopen_completed_campaign\(uuid,text\) TO authenticated/i);

console.log("PASS same-campaign audited reopen migration contract checks");
