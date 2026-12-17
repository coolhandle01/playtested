import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261214095800_tester_tip_dispute_fee_rules.sql", import.meta.url,
), "utf8");
const db = new PGlite();
await db.exec(`
  CREATE SCHEMA playtested_studios;
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;
`);
await db.exec(migration);

const empty = await db.query(
  "SELECT count(*)::integer AS count FROM playtested_studios.tester_tip_dispute_fee_rules WHERE enabled",
);
assert.equal(Number(empty.rows[0].count), 0, "No dispute fee prices may be enabled by default.");

await db.query(`
  INSERT INTO playtested_studios.tester_tip_dispute_fee_rules
    (payout_country,fee_currency,dispute_received_fee_minor,dispute_countered_fee_minor,enabled,verification_reference)
  VALUES ('GB','gbp',2000,2000,true,'Stripe UK connected Standard pricing confirmation')
`);
const exact = await db.query(
  "SELECT * FROM public.tester_tip_get_dispute_fee_rule('gb','GBP')",
);
assert.equal(exact.rows.length, 1);
assert.equal(exact.rows[0].enabled, true);
assert.ok(exact.rows[0].id);
assert.equal(Number(exact.rows[0].dispute_received_fee_minor), 2000);
assert.equal(Number(exact.rows[0].dispute_countered_fee_minor), 2000);

const wrongCurrency = await db.query(
  "SELECT * FROM public.tester_tip_get_dispute_fee_rule('GB','usd')",
);
assert.equal(wrongCurrency.rows.length, 0, "A country must not inherit a different currency's dispute prices.");
await assert.rejects(
  db.query(`
    INSERT INTO playtested_studios.tester_tip_dispute_fee_rules
      (payout_country,fee_currency,dispute_received_fee_minor,dispute_countered_fee_minor,enabled)
    VALUES ('US','usd',1500,1500,true)
  `),
  /check constraint/i,
);
await assert.rejects(
  db.query(`
    INSERT INTO playtested_studios.tester_tip_dispute_fee_rules
      (payout_country,fee_currency,dispute_received_fee_minor,dispute_countered_fee_minor,enabled)
    VALUES ('CA','cad',1500,1500,true)
  `),
  /check constraint/i,
  "Enabling a rule without a verification reference must fail.",
);

const privileges = await db.query(`
  SELECT
    has_table_privilege('anon','playtested_studios.tester_tip_dispute_fee_rules','SELECT') AS anon_select,
    has_function_privilege('service_role','public.tester_tip_get_dispute_fee_rule(text,text)','EXECUTE') AS service_exec,
    has_function_privilege('anon','public.tester_tip_get_dispute_fee_rule(text,text)','EXECUTE') AS anon_exec
`);
assert.equal(privileges.rows[0].anon_select, false);
assert.equal(privileges.rows[0].service_exec, true);
assert.equal(privileges.rows[0].anon_exec, false);

await db.close();
console.log("Tester-tip dispute fee rule tests passed.");
