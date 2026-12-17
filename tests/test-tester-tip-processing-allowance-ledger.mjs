import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
await db.exec(`
  CREATE SCHEMA playtested_studios;
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;

  CREATE TABLE public.community_game_tests (
    id uuid PRIMARY KEY,
    status text NOT NULL,
    review_outcome text,
    replacement_at timestamptz,
    feedback_usefulness text,
    tester_id uuid NOT NULL,
    playtest_id uuid NOT NULL
  );
  CREATE TABLE public.community_playtests (
    id uuid PRIMARY KEY,
    developer_id uuid NOT NULL
  );
  CREATE TABLE playtested_studios.tester_tips (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    test_id uuid NOT NULL,
    playtest_id uuid NOT NULL,
    developer_id uuid NOT NULL,
    tester_id uuid NOT NULL,
    tip_amount_pence integer NOT NULL,
    platform_fee_pence integer NOT NULL,
    total_amount_pence integer NOT NULL,
    currency text NOT NULL DEFAULT 'gbp',
    fee_rules_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    status text NOT NULL,
    stripe_connected_account_id text,
    stripe_checkout_session_id text,
    stripe_checkout_expires_at timestamptz,
    stripe_checkout_success_url text,
    stripe_checkout_cancel_url text,
    checkout_recovery_version boolean NOT NULL DEFAULT false,
    stripe_charge_id text,
    actual_processing_fee_pence integer,
    actual_fx_fee_pence integer,
    stripe_processing_fee_refund_pence integer,
    stripe_application_fee_refund_id text,
    refunded_amount_pence integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    paid_at timestamptz,
    CONSTRAINT tester_tips_total_amount_pence_check
      CHECK (total_amount_pence = tip_amount_pence + platform_fee_pence)
  );
  CREATE FUNCTION playtested_studios.calculate_tester_tip_fee_pence(integer)
  RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 100';
`);

const migration = await readFile(new URL(
  "../supabase/migrations/20261214095200_tester_tip_processing_allowance_ledger.sql",
  import.meta.url,
), "utf8");
await db.exec(migration);

const testId = "10000000-0000-4000-8000-000000000001";
const developerId = "20000000-0000-4000-8000-000000000001";
const testerId = "30000000-0000-4000-8000-000000000001";
const playtestId = "40000000-0000-4000-8000-000000000001";
await db.query(
  "INSERT INTO public.community_game_tests (id,status,review_outcome,replacement_at,feedback_usefulness,tester_id,playtest_id) VALUES ($1,'reviewed','accepted',NULL,'useful',$2,$3)",
  [testId,testerId,playtestId],
);
await db.query(
  "INSERT INTO public.community_playtests (id,developer_id) VALUES ($1,$2)",
  [playtestId,developerId],
);

const snapshot = [{ country_surcharge_pence: 0, processing_fee_allowance_pence: 57 }];
const inserted = await db.query(
  "SELECT public.tester_tip_create_ledger($1,$2,1000,100,57,1157,$3::jsonb) AS id",
  [testId,developerId,JSON.stringify(snapshot)],
);
const tipId = inserted.rows[0].id;
assert.ok(tipId, "the seven-argument ledger RPC must create a pending tip");

const ledger = await db.query(
  "SELECT tip_amount_pence,platform_fee_pence,processing_fee_allowance_pence,application_fee_amount_pence,total_amount_pence,currency,status FROM playtested_studios.tester_tips WHERE id=$1",
  [tipId],
);
assert.deepEqual(ledger.rows[0], {
  tip_amount_pence: 1000,
  platform_fee_pence: 100,
  processing_fee_allowance_pence: 57,
  application_fee_amount_pence: 157,
  total_amount_pence: 1157,
  currency: "gbp",
  status: "pending",
});

const recovered = await db.query(
  "SELECT id,tip_amount_pence,platform_fee_pence,total_amount_pence,processing_fee_allowance_pence,application_fee_amount_pence FROM public.tester_tip_get_checkout_recovery_v2($1,$2)",
  [testId,developerId],
);
assert.equal(recovered.rows.length,1);
assert.equal(recovered.rows[0].id,tipId);
assert.equal(recovered.rows[0].processing_fee_allowance_pence,57);
assert.equal(recovered.rows[0].application_fee_amount_pence,157);

await assert.rejects(
  db.query(
    "SELECT public.tester_tip_create_ledger($1,$2,1000,100,57,1156,$3::jsonb)",
    [testId,developerId,JSON.stringify(snapshot)],
  ),
  /Invalid tester tip amounts/,
  "the ledger RPC must reject a total that does not include the full processing allowance",
);

const privileges = await db.query(`
  SELECT
    has_function_privilege('service_role','public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,jsonb)','EXECUTE') AS service_create,
    has_function_privilege('anon','public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,jsonb)','EXECUTE') AS anon_create,
    has_function_privilege('service_role','public.tester_tip_get_checkout_recovery_v2(uuid,uuid)','EXECUTE') AS service_recovery,
    has_function_privilege('anon','public.tester_tip_get_checkout_recovery_v2(uuid,uuid)','EXECUTE') AS anon_recovery
`);
assert.deepEqual(privileges.rows[0], {
  service_create: true,
  anon_create: false,
  service_recovery: true,
  anon_recovery: false,
});

console.log("Tester-tip processing allowance ledger RPC migration tests passed.");
await db.close();
