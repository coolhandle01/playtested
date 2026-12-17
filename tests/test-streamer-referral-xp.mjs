import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  "supabase/migrations/20261217200000_streamer_referral_xp_25.sql",
  "utf8"
);
const progressMigration = await readFile(
  "supabase/migrations/20261217210000_featured_streamer_public_progress.sql",
  "utf8"
);
const progressComponent = await readFile("app/components/FeaturedStreamerProgress.tsx", "utf8");

assert.match(
  migration,
  /set xp_amount = 25[\s\S]*?where award_type = 'referred_registration'/,
  "Existing referral awards are raised to 25 XP"
);
assert.match(
  migration,
  /partner\.claimed_user_id,[\s\S]*?25,[\s\S]*?'referred_registration'/,
  "Future recruited registrations award 25 XP"
);
assert.match(
  migration,
  /revoke all on function public\._award_streamer_referral_signup\(\)[\s\S]*?from public, anon, authenticated/i,
  "The trigger function remains non-callable by client roles"
);
assert.doesNotMatch(
  migration,
  /featured_welcome[\s\S]*?set xp_amount/,
  "The 50 XP welcome award is not changed"
);
assert.match(progressMigration, /create or replace function public\.get_featured_streamer_progress\(p_slug text\)/i, "Public progress is queried for a specific streamer");
assert.match(progressMigration, /grant execute on function public\.get_featured_streamer_progress\(text\) to anon, authenticated/i, "Public streamer cards can read aggregate progress");
assert.match(progressComponent, /rpc\("get_featured_streamer_progress",\{p_slug:slug\}\)/, "Each card requests progress for its own slug");
assert.doesNotMatch(progressComponent, /get_my_featured_streamer_progress/, "Public cards do not use the signed-in user preview RPC");
console.log("PASS Featured Streamer referral awards and slug-specific public XP display.");
