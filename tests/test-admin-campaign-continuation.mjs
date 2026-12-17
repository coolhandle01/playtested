import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  new URL("../supabase/migrations/20261217190000_admin_campaign_continuations.sql", import.meta.url),
  "utf8"
);
const fix = await readFile(
  new URL("../supabase/migrations/20261217191000_fix_admin_campaign_continuation_key_variable.sql", import.meta.url),
  "utf8"
);
const section = (source, start, end) => {
  const from = source.indexOf(start);
  assert.notEqual(from, -1, `Missing section: ${start}`);
  const to = source.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `Missing section end: ${end}`);
  return source.slice(from, to);
};

assert.match(migration, /begin;[\s\S]*notify pgrst,'reload schema';[\s\S]*commit;/i);
assert.match(migration, /create table playtested_studios\.admin_campaign_continuation_grants/i);
assert.match(migration, /enable row level security[\s\S]*revoke all[\s\S]*from public, anon, authenticated, service_role/i);

const launch = section(
  migration,
  "create or replace function playtested_studios.first_launch",
  "create or replace function public.admin_create_campaign_continuation"
);
assert.match(launch, /join public\.profiles p on p\.id=g\.actor_id and p\.role='admin'/);
assert.match(launch, /g\.actor_id=auth\.uid\(\)/);
assert.match(launch, /g\.consumed_at is null/);
assert.match(launch, /g\.expires_at>clock_timestamp\(\)/);
assert.match(launch, /if admin_continuation then[\s\S]*update playtested_studios\.admin_campaign_continuation_grants[\s\S]*set consumed_at=clock_timestamp\(\)/);
assert.match(launch, /if usage\.next_at is not null then/);
assert.match(launch, /if game_ready>launched then/);
assert.match(launch, /if admin_continuation then[\s\S]*The campaign publication timestamp[\s\S]*return;[\s\S]*select max\(l\.launched_at\)/);
assert.match(launch, /insert into playtested_studios\.launches/);
assert.doesNotMatch(launch, /alter table public\.community_playtests disable trigger/i);

const create = section(
  fix,
  "create or replace function public.admin_create_campaign_continuation",
  "revoke all on function public.admin_create_campaign_continuation"
);
assert.match(create, /p\.role='admin'/);
assert.match(create, /p_reason/);
assert.match(create, /source_campaign\.status<>'closed' or source_campaign\.completed_at is null/);
assert.match(create, /source_round\.state<>'completed'/);
assert.match(create, /r\.sequence_number\) into latest_sequence/);
assert.match(create, /latest_sequence is distinct from source_round\.sequence_number/);
assert.match(create, /s\.status='Approved'/);
assert.match(create, /v_round_game_key:=public\._feedback_campaign_game_key/);
assert.match(create, /v_launch_game_key:=playtested_studios\.identity\(/);
assert.match(create, /if v_round_game_key is null or v_launch_game_key is null then/);
assert.match(create, /r\.game_key=v_round_game_key/);
assert.match(create, /playtested_studios\.workspace_for\(v_launch_game_key\) is not null/);
assert.match(create, /submission_id,v_launch_game_key,auth\.uid\(\)/);
assert.doesNotMatch(create, /r\.game_key=game_key/);
assert.match(create, /c\.status in \('draft','open','paused'\)/);
assert.match(create, /one permitted administrator follow-up/i);
assert.match(create, /values \([\s\S]*source_campaign\.audience,2,/);
assert.match(create, /'Follow-up','draft'/);
assert.match(create, /insert into playtested_studios\.campaign_place_grants[\s\S]*new_campaign_id,2/);
assert.match(create, /update public\.community_playtests[\s\S]*set status='open'/);
assert.match(create, /result_campaign\.target_testers<>2/);
assert.match(create, /'launch_entitlement_consumed',false/);
assert.match(create, /'audit_reason',btrim\(p_reason\)/);
assert.match(create, /source_campaign_id,campaign_id,developer_id,submission_id,game_key,[\s\S]*actor_id,reason,expires_at/);
assert.match(fix, /grant execute on function public\.admin_create_campaign_continuation\(uuid,text\)\s+to authenticated/i);

console.log("PASS admin campaign continuation migration contract checks");
