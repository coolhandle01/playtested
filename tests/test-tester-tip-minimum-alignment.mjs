import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261214095300_tester_tip_minimum_alignment.sql", import.meta.url,
), "utf8");

const db = new PGlite();
await db.exec(`
  CREATE SCHEMA playtested_studios;
  CREATE TABLE playtested_studios.tester_tips (
    id uuid PRIMARY KEY,
    tip_amount_pence integer NOT NULL,
    CONSTRAINT tester_tips_tip_amount_pence_check CHECK (tip_amount_pence BETWEEN 500 AND 3000)
  );
  CREATE TABLE playtested_studios.tester_tip_fee_rules (
    rule_order smallint NOT NULL,
    from_pence integer NOT NULL,
    to_pence integer,
    fee_type text NOT NULL,
    fee_value integer NOT NULL,
    description text NOT NULL,
    active boolean NOT NULL DEFAULT true
  );
  INSERT INTO playtested_studios.tester_tip_fee_rules
    (rule_order,from_pence,to_pence,fee_type,fee_value,description)
  VALUES
    (1,0,1000,'fixed',150,'Fixed fee'),
    (2,1000,1500,'percentage',2000,'20 percent'),
    (3,1500,2500,'percentage',500,'5 percent'),
    (4,2500,NULL,'percentage',1000,'10 percent');
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT NULL::uuid $$;
  CREATE TABLE public.community_game_tests(id uuid,playtest_id uuid,tester_id uuid,status text,review_outcome text,replacement_at timestamptz,feedback_usefulness text);
  CREATE TABLE public.community_playtests(id uuid,developer_id uuid,title text);
  CREATE TABLE playtested_studios.tester_stripe_accounts(tester_id uuid,merchant_stripe_account_id text,standard_merchant_stripe_account_id text);
  CREATE TABLE playtested_studios.tester_tip_payout_setup_waitlist(test_id uuid,developer_id uuid,tester_id uuid,tip_amount_pence integer,notified_ready_at timestamptz,UNIQUE(test_id,developer_id));
  CREATE TABLE public.notification_delivery_keys(recipient_id uuid,dedupe_key text,UNIQUE(recipient_id,dedupe_key));
  CREATE TABLE public.notifications(recipient_id uuid,kind text,title text,message text,href text,entity_type text,entity_id uuid,dedupe_key text);
  CREATE FUNCTION public.tester_tip_has_legacy_express_account(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT false $$;
`);

await db.exec(migration);

await db.query(
  "INSERT INTO playtested_studios.tester_tips(id,tip_amount_pence) VALUES($1,300)",
  ["00000000-0000-4000-8000-000000000001"],
);
await assert.rejects(
  db.query("INSERT INTO playtested_studios.tester_tips(id,tip_amount_pence) VALUES($1,299)",
    ["00000000-0000-4000-8000-000000000002"]),
  /check constraint/i,
);
const { rows } = await db.query(
  "SELECT playtested_studios.calculate_tester_tip_fee_pence(300) AS fee",
);
assert.equal(Number(rows[0].fee), 150);
await assert.rejects(
  db.query("SELECT playtested_studios.calculate_tester_tip_fee_pence(299)"),
  /between £3 and £30/i,
);

await db.close();
console.log("Tester-tip £3 minimum alignment migration tests passed.");
