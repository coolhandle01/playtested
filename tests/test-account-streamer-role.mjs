import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const account = readFileSync(new URL("../app/account/page.tsx", import.meta.url), "utf8");
const migration = readFileSync(
  new URL("../supabase/migrations/20261218230447_allow_streamer_account_role_preference.sql", import.meta.url),
  "utf8",
);

assert.match(account, /id: "streamer", title: "Streamer"/);
assert.match(account, /checked=\{selected\} onChange=\{\(\) => toggleRole\(role\.id\)\}/);
assert.match(account, /supabase\.rpc\("get_my_featured_streamer_progress"\)/);
assert.match(account, /role\.id === "streamer" && isFeaturedStreamer && streamerProgress/);
assert.match(account, /streamerProgress\.xp/);
assert.match(account, /streamerProgress\.level/);
assert.match(account, /streamerProgress\.nextLevelXp - streamerProgress\.xp/);
assert.match(account, /isFeatured && !savedRoles\.includes\("streamer"\)/);

const selectableRolesBlock = account.match(/const availableRoles = \[([\s\S]*?)\] as const;/)?.[1] ?? "";
assert.ok(!selectableRolesBlock.includes("featured_streamer"), "Featured Streamer approval must remain admin-managed.");

assert.match(migration, /role_name not in \('player', 'tester', 'developer', 'streamer'\)/);
assert.doesNotMatch(migration, /role_name not in \([^)]*featured_streamer/);
assert.match(migration, /@> array\['featured_streamer'\]::text\[\]/);
assert.match(migration, /select 'streamer'::text\s+where preserve_featured_streamer/);
assert.match(migration, /select 'featured_streamer'::text\s+where preserve_featured_streamer/);
assert.match(migration, /set roles = cleaned_roles/);

console.log("Selectable Streamer preference and admin-only Featured Streamer checks passed.");
