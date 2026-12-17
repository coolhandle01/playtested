import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261214096200_tester_tip_actual_stripe_fee_breakdown.sql", import.meta.url,
), "utf8");

const db = new PGlite();
await db.exec(`
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;
  CREATE SCHEMA playtested_studios;
  CREATE TABLE playtested_studios.tester_tips (
    id uuid PRIMARY KEY,
    actual_processing_fee_pence integer,
    actual_fx_fee_pence integer NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
`);
await db.exec(migration);

const tipId = "00000000-0000-4000-8000-000000000001";
await db.query("INSERT INTO playtested_studios.tester_tips(id) VALUES ($1)", [tipId]);

await db.query(
  "SELECT public.tester_tip_record_actual_stripe_fees($1, $2, $3)",
  [tipId, 87, 0],
);
let row = (await db.query(
  "SELECT actual_processing_fee_pence, actual_fx_fee_pence FROM playtested_studios.tester_tips WHERE id=$1",
  [tipId],
)).rows[0];
assert.equal(Number(row.actual_processing_fee_pence), 87);
assert.equal(Number(row.actual_fx_fee_pence), 0);

// Replaying the same Stripe event is idempotent.
await db.query(
  "SELECT public.tester_tip_record_actual_stripe_fees($1, $2, $3)",
  [tipId, 87, 0],
);
await assert.rejects(
  db.query("SELECT public.tester_tip_record_actual_stripe_fees($1, $2, $3)", [tipId, 88, 0]),
  /conflicts with a previous reconciliation/,
  "a second, conflicting Stripe fee snapshot must not overwrite the first",
);
await assert.rejects(
  db.query("SELECT public.tester_tip_record_actual_stripe_fees($1, $2, $3)", [tipId, -1, 0]),
  /Invalid actual Stripe fee breakdown/,
);
await assert.rejects(
  db.query("SELECT public.tester_tip_record_actual_stripe_fees($1, $2, $3)", [
    "00000000-0000-4000-8000-000000000099", 10, 0,
  ]),
  /not found or actual Stripe fee breakdown conflicts/,
);

const privileges = await db.query(`
  SELECT
    has_function_privilege('service_role','public.tester_tip_record_actual_stripe_fees(uuid,integer,integer)','EXECUTE') AS service_exec,
    has_function_privilege('anon','public.tester_tip_record_actual_stripe_fees(uuid,integer,integer)','EXECUTE') AS anon_exec
`);
assert.equal(privileges.rows[0].service_exec, true);
assert.equal(privileges.rows[0].anon_exec, false);

await db.close();
console.log("Actual Stripe fee snapshot migration tests passed.");
