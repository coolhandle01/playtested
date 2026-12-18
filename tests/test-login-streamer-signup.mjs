import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const login = readFileSync("app/login/page.tsx", "utf8");
const google = readFileSync("app/login/GoogleSignInButton.tsx", "utf8");
const callback = readFileSync("app/auth/callback/route.ts", "utf8");
const freshSignup = readFileSync("tests/test-fresh-signup.mjs", "utf8");
const migration = readFileSync(
  "supabase/migrations/20261218232511_allow_streamer_signup_role.sql",
  "utf8",
);

assert.match(login, /type SignupRole = .*"streamer"/);
assert.match(login, /value: "streamer", label: "Streamer"/);
assert.match(login, /description: "Share streams"/);
assert.match(login, /Streamer selection shows interest only; Featured status and XP need approval/);
assert.match(login, /value === "streamer"/);
assert.match(google, /type SignupRole = .*"streamer"/);
assert.match(google, /signupRoles\.join\(","\)/);
assert.match(callback, /new Set\(\["player", "tester", "developer", "streamer"\]\)/);
assert.match(callback, /update_my_roles/);
assert.match(freshSignup, /\['streamer',\['streamer'\],\['streamer'\]\]/);
assert.match(freshSignup, /Self-selected Streamer must not grant Featured Streamer approval/);
assert.match(freshSignup, /Self-selected Streamer must not receive featured progress/);

assert.match(migration, /role_name in \('player', 'tester', 'developer', 'streamer'\)/i);
assert.doesNotMatch(migration, /role_name IN \([^)]*featured_streamer/);
assert.match(migration, /insert into public\.profiles \(id, display_name, roles\)/i);
assert.match(migration, /insert into public\.wallets/i);

console.log("Streamer signup role is selectable through email and Google onboarding without granting Featured Streamer access.");
