import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const migration = await readFile(
  "supabase/migrations/20261217200000_streamer_referral_xp_25.sql",
  "utf8"
);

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
console.log("PASS Featured Streamer referrals award 25 XP for new signups and correct existing referral awards without changing welcome XP.");
