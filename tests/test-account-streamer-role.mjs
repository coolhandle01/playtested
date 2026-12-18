import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const account = readFileSync(new URL("../app/account/page.tsx", import.meta.url), "utf8");
const migration = readFileSync(
  new URL("../supabase/migrations/20261218223202_preserve_featured_streamer_account_role.sql", import.meta.url),
  "utf8",
);

assert.match(account, /supabase\.rpc\("get_my_featured_streamer_progress"\)/);
assert.match(account, /streamerData && streamerData\.is_preview !== true/);
assert.match(account, /<span className="block text-base font-semibold text-white">Streamer<\/span>/);
assert.match(account, /checked=\{isFeaturedStreamer\} disabled readOnly/);
assert.match(account, /isFeaturedStreamer && streamerProgress &&/);
assert.match(account, /For approved Featured Streamers\. This role is assigned by Playtested\./);
assert.match(account, /streamerProgress\.xp/);
assert.match(account, /streamerProgress\.level/);
assert.match(account, /streamerProgress\.nextLevelXp - streamerProgress\.xp/);
assert.match(account, /<span className="block text-base font-semibold text-white">Streamer<\/span>/);

const selectableRolesBlock = account.match(/const availableRoles = \[([\s\S]*?)\] as const;/)?.[1] ?? "";
assert.ok(!selectableRolesBlock.includes("featured_streamer"), "Featured Streamer must remain admin-managed, not self-selectable.");

assert.match(migration, /role_name not in \('player', 'tester', 'developer'\)/);
assert.match(migration, /coalesce\(profiles\.roles/);
assert.match(migration, /@> array\['featured_streamer'\]::text\[\]/);
assert.match(migration, /select 'featured_streamer'::text\s+where preserve_featured_streamer/);
assert.match(migration, /set roles = cleaned_roles/);

console.log("Featured Streamer account role checks passed.");
