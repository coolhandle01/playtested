import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  new URL("../supabase/migrations/20261217194000_moxriding_resumed_discovery_order.sql", import.meta.url),
  "utf8"
);

assert.match(migration, /BEGIN;[\s\S]*NOTIFY pgrst,'reload schema';[\s\S]*COMMIT;/i);
assert.match(migration, /get_discoverable_community_test_games/);
assert.match(migration, /coalesce\(reopened\.reopened_at,c\.published_at,c\.created_at,s\.submitted_at\)/);
assert.match(migration, /admin_campaign_reopen_audits reopened on reopened\.campaign_id=c\.id/);
assert.match(migration, /original campaign publication timestamp untouched/i);
console.log("PASS resumed claimable campaign discovery ordering migration checks");
