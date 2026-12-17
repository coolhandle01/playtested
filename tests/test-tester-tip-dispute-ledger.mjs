import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261214095400_tester_tip_dispute_ledger.sql", import.meta.url,
), "utf8");
const db = new PGlite();
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA playtested_studios;
    CREATE TABLE playtested_studios.tester_tips(
      id uuid PRIMARY KEY,
      status text NOT NULL CHECK(status IN ('pending','checkout_created','paid','failed','expired','refunded','partially_refunded','disputed')),
      total_amount_pence integer NOT NULL,
      refunded_amount_pence integer NOT NULL DEFAULT 0,
      stripe_payment_intent_id text,
      stripe_charge_id text,
      updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await db.exec(migration);
  const tip = "10000000-0000-4000-8000-000000000001";
  await db.query(`
    INSERT INTO playtested_studios.tester_tips
      (id,status,total_amount_pence,stripe_payment_intent_id,stripe_charge_id)
    VALUES($1,'paid',1150,'pi_dispute_test','ch_dispute_test')
  `, [tip]);

  const record = (status, fee = null, currency = null, closedAt = null, eventAt = "2026-12-13T09:00:00Z") =>
    db.query(`SELECT public.tester_tip_record_dispute(
      $1,$2,$3,$4,$5,$6,$7,$8,$9
    )`, [tip,"pi_dispute_test","ch_dispute_test","dp_dispute_test",status,fee,currency,closedAt,eventAt]);

  await record("needs_response");
  await record("needs_response");
  let row = (await db.query("SELECT * FROM playtested_studios.tester_tips WHERE id=$1",[tip])).rows[0];
  assert.equal(row.status,"disputed");
  assert.equal(row.stripe_dispute_id,"dp_dispute_test");
  assert.equal(row.stripe_dispute_status,"needs_response");

  const closedAt = "2026-12-13T10:00:00Z";
  await record("won",200,"gbp",closedAt,"2026-12-13T10:00:00Z");
  row = (await db.query("SELECT * FROM playtested_studios.tester_tips WHERE id=$1",[tip])).rows[0];
  assert.equal(row.stripe_dispute_status,"won");
  assert.equal(row.stripe_dispute_fee_pence,200);
  assert.equal(row.stripe_dispute_fee_currency,"gbp");
  assert.equal(new Date(row.stripe_dispute_closed_at).getTime(),new Date(closedAt).getTime());
  assert.equal(new Date(row.stripe_dispute_event_created_at).getTime(),new Date("2026-12-13T10:00:00Z").getTime());

  // A delayed earlier event must not reverse the final outcome or closed time.
  await record("under_review", null, null, null, "2026-12-13T09:30:00Z");
  row = (await db.query("SELECT * FROM playtested_studios.tester_tips WHERE id=$1",[tip])).rows[0];
  assert.equal(row.stripe_dispute_status,"won");
  assert.equal(new Date(row.stripe_dispute_closed_at).getTime(),new Date(closedAt).getTime());
  assert.equal(new Date(row.stripe_dispute_event_created_at).getTime(),new Date("2026-12-13T10:00:00Z").getTime());

  await assert.rejects(record("won", -1, "gbp"), /Invalid Stripe dispute reconciliation details/);
  await assert.rejects(db.query(`
    SELECT public.tester_tip_record_dispute(
      $1,'pi_other','ch_dispute_test','dp_dispute_test','lost',NULL,NULL,NULL
    )`,[tip]),/identifiers conflict/);
  const privileges = await db.query(`
    SELECT has_function_privilege('authenticated',
      'public.tester_tip_record_dispute(uuid,text,text,text,text,integer,text,timestamp with time zone,timestamp with time zone)','EXECUTE') AS authenticated_allowed,
      has_function_privilege('service_role',
      'public.tester_tip_record_dispute(uuid,text,text,text,text,integer,text,timestamp with time zone,timestamp with time zone)','EXECUTE') AS service_allowed
  `);
  assert.equal(privileges.rows[0].authenticated_allowed,false);
  assert.equal(privileges.rows[0].service_allowed,true);
  console.log("Tester-tip dispute ledger migration tests passed.");
} finally {
  await db.close();
}
