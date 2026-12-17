import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261214095500_tester_tip_refund_ledger.sql", import.meta.url,
), "utf8");
const reconciliationMigration = await readFile(new URL(
  "../supabase/migrations/20261214096000_tester_tip_processing_reconciliation_legs.sql", import.meta.url,
), "utf8");
const stateMigration = await readFile(new URL(
  "../supabase/migrations/20261214096100_tester_tip_processing_reconciliation_state.sql", import.meta.url,
), "utf8");
const db = new PGlite();
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA playtested_studios;
    CREATE TABLE playtested_studios.tester_tips(
      id uuid PRIMARY KEY,
      processing_fee_shortfall_pence integer NOT NULL DEFAULT 0,
      processing_fee_reconciliation_status text NOT NULL DEFAULT 'not_started',
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
    );
  `);
  await db.exec(migration);
  await db.exec(reconciliationMigration);
  await db.exec(stateMigration);
  const tip = "10000000-0000-4000-8000-000000000001";
  await db.query("INSERT INTO playtested_studios.tester_tips(id) VALUES($1)",[tip]);

  const initialLegs = (await db.query(`
    SELECT processing_tester_refund_status,processing_developer_refund_status,
      processing_application_fee_offset_status,processing_reconciliation_updated_at
    FROM playtested_studios.tester_tips WHERE id=$1
  `,[tip])).rows[0];
  assert.deepEqual(initialLegs, {
    processing_tester_refund_status:"not_started",
    processing_developer_refund_status:"not_started",
    processing_application_fee_offset_status:"not_started",
    processing_reconciliation_updated_at:null,
  },"all reconciliation legs begin explicitly unstarted, including historical rows");
  await db.query(`
    UPDATE playtested_studios.tester_tips SET
      processing_tester_refund_status='succeeded',processing_tester_refund_id='fr_tester_offset',
      processing_developer_refund_status='pending',processing_developer_refund_id='re_developer_return',
      processing_application_fee_offset_status='not_started'
    WHERE id=$1
  `,[tip]);
  const partialLegs = (await db.query(`
    SELECT processing_tester_refund_status,processing_tester_refund_id,
      processing_developer_refund_status,processing_developer_refund_id,
      processing_application_fee_offset_status
    FROM playtested_studios.tester_tips WHERE id=$1
  `,[tip])).rows[0];
  assert.deepEqual(partialLegs, {
    processing_tester_refund_status:"succeeded",processing_tester_refund_id:"fr_tester_offset",
    processing_developer_refund_status:"pending",processing_developer_refund_id:"re_developer_return",
    processing_application_fee_offset_status:"not_started",
  },"each Stripe refund leg persists independently while later legs remain incomplete");
  await assert.rejects(
    db.query("UPDATE playtested_studios.tester_tips SET processing_developer_refund_id='fr_wrong_prefix' WHERE id=$1",[tip]),
    /check constraint/i,"developer charge refund IDs must be Stripe re_ identifiers",
  );
  await assert.rejects(
    db.query("UPDATE playtested_studios.tester_tips SET processing_application_fee_offset_status='complete' WHERE id=$1",[tip]),
    /check constraint/i,"leg statuses must use the explicit state machine",
  );
  // The preceding direct-write fixture verifies independent columns. Reset
  // it before exercising the RPC state machine from a genuinely unstarted row.
  await db.query(`
    UPDATE playtested_studios.tester_tips SET
      processing_tester_refund_status='not_started',processing_tester_refund_id=NULL,
      processing_developer_refund_status='not_started',processing_developer_refund_id=NULL,
      processing_application_fee_offset_status='not_started',processing_application_fee_offset_id=NULL
    WHERE id=$1
  `,[tip]);
  const setLeg = (leg,status,id=null,shortfall=null) =>
    db.query("SELECT public.tester_tip_set_processing_refund_leg($1,$2,$3,$4,$5)",
      [tip,leg,status,id,shortfall]);
  const state = async () => (await db.query(`
    SELECT processing_tester_refund_status,processing_developer_refund_status,
      processing_application_fee_offset_status,processing_fee_reconciliation_status,
      processing_fee_shortfall_pence
    FROM playtested_studios.tester_tips WHERE id=$1
  `,[tip])).rows[0];

  await setLeg("tester","pending","fr_tester_offset");
  assert.equal((await state()).processing_fee_reconciliation_status,"pending",
    "one pending leg cannot mark the whole reconciliation complete");
  await setLeg("tester","succeeded","fr_tester_offset");
  await setLeg("developer","pending","re_developer_return");
  await setLeg("developer","succeeded","re_developer_return");
  await setLeg("application_fee_offset","pending","fr_fee_offset");
  assert.equal((await state()).processing_fee_reconciliation_status,"pending",
    "the matching application-fee offset is required before completion");
  await setLeg("application_fee_offset","succeeded","fr_fee_offset");
  assert.equal((await state()).processing_fee_reconciliation_status,"reconciled",
    "all three succeeded legs are required for reconciliation");
  await assert.rejects(setLeg("tester","pending","fr_tester_offset"),/immutable/,
    "a succeeded leg cannot be downgraded by a delayed retry");
  await assert.rejects(setLeg("tester","succeeded","fr_another_refund"),/rebound/,
    "a leg cannot be rebound to a different Stripe refund ID");

  const shortTip = "10000000-0000-4000-8000-000000000002";
  await db.query("INSERT INTO playtested_studios.tester_tips(id) VALUES($1)",[shortTip]);
  await db.query("SELECT public.tester_tip_set_processing_refund_leg($1,'tester','succeeded',NULL,20)",[shortTip]);
  const shortState = (await db.query(
    "SELECT processing_fee_reconciliation_status,processing_fee_shortfall_pence FROM playtested_studios.tester_tips WHERE id=$1",
    [shortTip],
  )).rows[0];
  assert.equal(shortState.processing_fee_reconciliation_status,"shortfall");
  assert.equal(shortState.processing_fee_shortfall_pence,20,
    "an over-allowance shortfall remains visible even when no refund ID is created");
  await db.query("SELECT public.tester_tip_set_processing_refund_leg($1,'developer','manual_review')",[shortTip]);
  const failedShortState = (await db.query(
    "SELECT processing_fee_reconciliation_status,processing_fee_shortfall_pence FROM playtested_studios.tester_tips WHERE id=$1",
    [shortTip],
  )).rows[0];
  assert.equal(failedShortState.processing_fee_reconciliation_status,"failed",
    "an incomplete refund leg must not be hidden by an independent processing shortfall");
  assert.equal(failedShortState.processing_fee_shortfall_pence,20,
    "the shortfall amount remains visible when the overall state changes to failed");

  const noReturnTip = "10000000-0000-4000-8000-000000000003";
  await db.query("INSERT INTO playtested_studios.tester_tips(id) VALUES($1)",[noReturnTip]);
  await db.query("SELECT public.tester_tip_set_processing_refund_leg($1,'tester','succeeded')",[noReturnTip]);
  await db.query("SELECT public.tester_tip_set_processing_refund_leg($1,'developer','not_required')",[noReturnTip]);
  await db.query("SELECT public.tester_tip_set_processing_refund_leg($1,'application_fee_offset','not_required')",[noReturnTip]);
  assert.equal((await db.query("SELECT processing_fee_reconciliation_status FROM playtested_studios.tester_tips WHERE id=$1",[noReturnTip])).rows[0].processing_fee_reconciliation_status,
    "reconciled","unused refund legs can be explicitly marked not_required when there is no allowance to return");

  const privileges = await db.query(`
    SELECT has_function_privilege('authenticated',
      'public.tester_tip_set_processing_refund_leg(uuid,text,text,text,integer)','EXECUTE') AS auth_allowed,
      has_function_privilege('service_role',
      'public.tester_tip_set_processing_refund_leg(uuid,text,text,text,integer)','EXECUTE') AS service_allowed
  `);
  assert.equal(privileges.rows[0].auth_allowed,false);
  assert.equal(privileges.rows[0].service_allowed,true);

  const record = (kind,id,parent,amount,status="succeeded",purpose=null) =>
    db.query(`SELECT public.tester_tip_record_refund_event($1,$2,$3,$4,$5,'gbp',$6,$7)`,
      [tip,kind,id,parent,amount,status,purpose]);

  await record("customer_charge","re_customer_1","ch_customer_1",500);
  await record("customer_charge","re_customer_1","ch_customer_1",500);
  await record("customer_charge","re_customer_2","ch_customer_1",300,"pending");
  await record("customer_charge","re_customer_2","ch_customer_1",300,"succeeded");
  await record("platform_application_fee","fr_fee_1","fee_parent_1",87,"succeeded","tester_tip_processing_fee_offset");

  const rows = (await db.query(`
    SELECT refund_kind,stripe_refund_id,amount_pence,refund_status,purpose
    FROM playtested_studios.tester_tip_refunds ORDER BY stripe_refund_id
  `)).rows;
  assert.equal(rows.length,3,"duplicate refund deliveries must not create duplicate ledger rows");
  assert.equal(rows.find(r=>r.stripe_refund_id==="re_customer_2").refund_status,"succeeded");
  assert.equal(rows.find(r=>r.stripe_refund_id==="fr_fee_1").refund_kind,"platform_application_fee");
  assert.equal(rows.find(r=>r.stripe_refund_id==="fr_fee_1").purpose,"tester_tip_processing_fee_offset");

  await assert.rejects(record("customer_charge","re_customer_1","ch_other",500),/conflicts/);
  await assert.rejects(record("customer_charge","re_invalid","ch_invalid",0),/Invalid tester-tip refund event/);
  const access = await db.query(`
    SELECT has_function_privilege('authenticated',
      'public.tester_tip_record_refund_event(uuid,text,text,text,integer,text,text,text)','EXECUTE') AS auth_allowed,
      has_function_privilege('service_role',
      'public.tester_tip_record_refund_event(uuid,text,text,text,integer,text,text,text)','EXECUTE') AS service_allowed
  `);
  assert.equal(access.rows[0].auth_allowed,false);
  assert.equal(access.rows[0].service_allowed,true);
  console.log("Tester-tip refund ledger migration tests passed.");
} finally {
  await db.close();
}
