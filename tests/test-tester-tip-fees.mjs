import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const foundation = await readFile(
  new URL("../supabase/migrations/20261125140000_tester_tips_stripe_foundation.sql", import.meta.url),
  "utf8",
);
const progressiveFees = await readFile(
  new URL("../supabase/migrations/20261214095600_tester_tip_progressive_minimum_fee.sql", import.meta.url),
  "utf8",
);
const scaledMarginSchedule = await readFile(
  new URL("../supabase/migrations/20261214096500_tester_tip_flat_one_pound_fee.sql", import.meta.url),
  "utf8",
);
const cases = await readFile(
  new URL("./test-tester-tip-fees.sql", import.meta.url),
  "utf8",
);
const db = new PGlite();

try {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA playtested_studios;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY);
    CREATE TABLE public.community_playtests (id uuid PRIMARY KEY);
    CREATE TABLE public.community_game_tests (id uuid PRIMARY KEY);
  `);
  await db.exec(foundation);
  await db.exec(progressiveFees);
  await db.exec(scaledMarginSchedule);
  // Re-running the migration must preserve the already-active target schedule.
  await db.exec(scaledMarginSchedule);
  await db.exec(cases);

  const activeRules = await db.query(
    "SELECT rule_order,from_pence,to_pence,fee_type,fee_value FROM playtested_studios.tester_tip_fee_rules WHERE active ORDER BY rule_order",
  );
  assert.equal(activeRules.rows.length, 3);
  assert.deepEqual(activeRules.rows.map(row => ({
    order: Number(row.rule_order),
    from: Number(row.from_pence),
    to: row.to_pence === null ? null : Number(row.to_pence),
    type: row.fee_type,
    value: Number(row.fee_value),
  })), [
    { order: 1, from: 0, to: 500, type: "fixed", value: 140 },
    { order: 2, from: 500, to: 1000, type: "percentage", value: 200 },
    { order: 3, from: 1000, to: null, type: "percentage", value: 400 },
  ]);
  const inactiveCount = await db.query(
    "SELECT count(*)::integer AS count FROM playtested_studios.tester_tip_fee_rules WHERE NOT active",
  );
  assert.ok(Number(inactiveCount.rows[0].count) >= 6,
    "previous fee bands must be retained as inactive history");

  const feeSource = await readFile(new URL("../lib/tester-tips/fees.ts", import.meta.url), "utf8");
  for (const code of ["AT", "BE", "BG", "CY", "DE", "EE", "ES", "FI", "FR", "GR", "HR", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PT", "SI", "SK"]) {
    assert.match(feeSource, new RegExp(`"${code}"`), `${code} should receive the EUR settlement buffer`);
  }
  for (const code of ["GB", "DK", "PL", "SE", "US", "CA"]) {
    assert.doesNotMatch(feeSource, new RegExp(`"${code}"`), `${code} should not receive the EUR settlement buffer`);
  }
  assert.ok(feeSource.includes("EURO_COUNTRY_CODES.has(countryCode.trim().toUpperCase()) ? 20 : 0"));
  console.log("Tester tip scaled £1.40 / 2% / 4% fee schedule and EUR country classification tests passed.");
} finally {
  await db.close();
}
