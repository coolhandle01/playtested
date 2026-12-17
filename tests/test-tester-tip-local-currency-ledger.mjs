import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
await db.exec(`
  CREATE SCHEMA playtested_studios;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
    AS 'SELECT nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid';
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;

  CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text);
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
    developer_id uuid NOT NULL,
    title text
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
      CHECK (total_amount_pence = tip_amount_pence + platform_fee_pence),
    CONSTRAINT tester_tips_check
      CHECK (total_amount_pence = tip_amount_pence + platform_fee_pence),
    CONSTRAINT tester_tips_currency_check CHECK (currency = 'gbp'),
    CONSTRAINT tester_tips_tip_amount_pence_check
      CHECK (tip_amount_pence BETWEEN 500 AND 3000)
  );
  CREATE FUNCTION playtested_studios.calculate_tester_tip_fee_pence(integer)
  RETURNS integer LANGUAGE sql IMMUTABLE AS 'SELECT 100';
`);

for (const path of [
  "../supabase/migrations/20261213203809_tester_tip_processing_allowance_rules.sql",
  "../supabase/migrations/20261214095200_tester_tip_processing_allowance_ledger.sql",
  "../supabase/migrations/20261214096000_tester_tip_processing_reconciliation_legs.sql",
  "../supabase/migrations/20261214096100_tester_tip_processing_reconciliation_state.sql",
  "../supabase/migrations/20261216100000_tester_tip_unreconciled_pause_guard.sql",
  "../supabase/migrations/20261216110000_tester_tip_settlement_currency_allowance_rules.sql",
  "../supabase/migrations/20261216120000_tester_tip_platform_settlement_audit.sql",
  "../supabase/migrations/20261216130000_tester_tip_history_local_currency.sql",
]) {
  const sql = await readFile(new URL(path, import.meta.url), "utf8");
  await db.exec(sql);
}

const testId = "10000000-0000-4000-8000-000000000001";
const developerId = "20000000-0000-4000-8000-000000000001";
const testerId = "30000000-0000-4000-8000-000000000001";
const playtestId = "40000000-0000-4000-8000-000000000001";
const testId2 = "10000000-0000-4000-8000-000000000002";
await db.query(
  "INSERT INTO public.community_game_tests (id,status,review_outcome,replacement_at,feedback_usefulness,tester_id,playtest_id) VALUES ($1,'reviewed','accepted',NULL,'useful',$2,$3)",
  [testId,testerId,playtestId],
);
await db.query(
  "INSERT INTO public.community_playtests (id,developer_id,title) VALUES ($1,$2,'Currency test game')",
  [playtestId,developerId],
);
await db.query(
  "INSERT INTO public.community_game_tests (id,status,review_outcome,replacement_at,feedback_usefulness,tester_id,playtest_id) VALUES ($1,'reviewed','accepted',NULL,'useful',$2,$3)",
  [testId2,testerId,playtestId],
);

const gbpRuleId = "50000000-0000-4000-8000-000000000001";
const usdRuleId = "60000000-0000-4000-8000-000000000001";
await db.query(
  "INSERT INTO playtested_studios.tester_tip_processing_allowance_rules (id,payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,processing_fixed_pence,fx_rate_bps,fx_fixed_pence,enabled,verification_reference) VALUES ($1,'GB','gbp','gbp','domestic',150,20,0,0,true,'ACCOUNT_VERIFIED:2026-12-16:UK domestic verified'),($2,'US','usd','usd','domestic',300,20,0,0,true,'ACCOUNT_VERIFIED:2026-12-16:US domestic verified')",
  [gbpRuleId,usdRuleId],
);

const makeSnapshot = ({
  payoutCountry,currency,ruleId,allowance,minimum,fxRate,fxSource="ECB_EXR_DAILY_REFERENCE_PLUS_500BPS",fxDate="2026-12-16",
}) => [{
  country_surcharge_pence: 0,
  payout_country: payoutCountry,
  charge_currency: currency,
  settlement_currency: currency,
  card_origin_rule: "domestic",
  processing_allowance_rule_id: ruleId,
  processing_fee_allowance_pence: allowance,
  processing_rate_bps: currency === "gbp" ? 150 : 300,
  processing_fixed_pence: 20,
  fx_rate_bps: 0,
  fx_fixed_pence: 0,
  processing_verification_reference: currency === "gbp"
    ? "ACCOUNT_VERIFIED:2026-12-16:UK domestic verified"
    : "ACCOUNT_VERIFIED:2026-12-16:US domestic verified",
  minimum_platform_retained_minor: minimum,
  minimum_margin_fx_rate: fxRate,
  minimum_margin_fx_source: fxSource,
  minimum_margin_fx_reference_date: fxDate,
}];

const gbpSnapshot = makeSnapshot({
  payoutCountry:"GB",currency:"gbp",ruleId:gbpRuleId,allowance:57,minimum:100,fxRate:1,fxSource:"GBP_FIXED",fxDate:null,
});
const gbpInserted = await db.query(
  "SELECT public.tester_tip_create_ledger($1,$2,1000,105,57,1162,'gbp',100,1,'GBP_FIXED',NULL,$3::jsonb) AS id",
  [testId,developerId,JSON.stringify(gbpSnapshot)],
);
const gbpTipId = gbpInserted.rows[0].id;
assert.ok(gbpTipId);
await db.query(
  "UPDATE playtested_studios.tester_tips SET status='paid',paid_at=now() WHERE id=$1",
  [gbpTipId],
);

const gbpRecovery = await db.query(
  "SELECT id,processing_fee_allowance_pence,application_fee_amount_pence,currency,minimum_platform_retained_minor,minimum_margin_fx_rate,minimum_margin_fx_source,minimum_margin_fx_reference_date FROM public.tester_tip_get_checkout_recovery_v2($1,$2)",
  [testId,developerId],
);
assert.equal(gbpRecovery.rows.length,1);
assert.deepEqual(gbpRecovery.rows[0],{
  id:gbpTipId,
  processing_fee_allowance_pence:57,
  application_fee_amount_pence:162,
  currency:"gbp",
  minimum_platform_retained_minor:100,
  minimum_margin_fx_rate:"1.000000000000",
  minimum_margin_fx_source:"GBP_FIXED",
  minimum_margin_fx_reference_date:null,
});
assert.equal(Number(gbpRecovery.rows[0].minimum_margin_fx_rate),1);

const usdSnapshot = makeSnapshot({
  payoutCountry:"US",currency:"usd",ruleId:usdRuleId,allowance:67,minimum:160,fxRate:1.33,
});
const usdInserted = await db.query(
  "SELECT public.tester_tip_create_ledger($1,$2,3800,180,67,4047,'usd',160,1.33,'ECB_EXR_DAILY_REFERENCE_PLUS_500BPS','2026-12-16',$3::jsonb) AS id",
  [testId2,developerId,JSON.stringify(usdSnapshot)],
);
const usdTipId = usdInserted.rows[0].id;
assert.ok(usdTipId);
await db.query(
  "UPDATE playtested_studios.tester_tips SET status='paid',paid_at=now() WHERE id=$1",
  [usdTipId],
);
await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [developerId]);
const developerTipHistory = await db.query(
  "SELECT status,tip_amount_pence,currency FROM public.get_developer_tester_tip($1)",
  [testId2],
);
assert.deepEqual(developerTipHistory.rows[0], {
  status:"paid",tip_amount_pence:3800,currency:"usd",
});
await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [testerId]);
const testerTipHistory = await db.query(
  "SELECT tip_amount_pence,currency FROM public.get_my_tester_tip_history() WHERE test_id=$1",
  [testId2],
);
assert.deepEqual(testerTipHistory.rows[0], {tip_amount_pence:3800,currency:"usd"});
const adminId = "70000000-0000-4000-8000-000000000001";
await db.query("INSERT INTO public.profiles(id,role) VALUES ($1,'admin')",[adminId]);
await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [adminId]);
const adminTipHistory = await db.query(
  "SELECT tip_amount_pence,currency FROM public.get_admin_tester_tip_history(ARRAY[$1]::uuid[])",
  [testId2],
);
assert.deepEqual(adminTipHistory.rows[0], {tip_amount_pence:3800,currency:"usd"});
const usdLedger = await db.query(
  "SELECT currency,tip_amount_pence,platform_fee_pence,processing_fee_allowance_pence,application_fee_amount_pence,total_amount_pence,minimum_platform_retained_minor FROM playtested_studios.tester_tips WHERE id=$1",
  [usdTipId],
);
assert.deepEqual(usdLedger.rows[0],{
  currency:"usd",
  tip_amount_pence:3800,
  platform_fee_pence:180,
  processing_fee_allowance_pence:67,
  application_fee_amount_pence:247,
  total_amount_pence:4047,
  minimum_platform_retained_minor:160,
});

await assert.rejects(
  db.query(
    "SELECT public.tester_tip_create_ledger($1,$2,1000,180,67,1247,'usd',160,1.33,'ECB_EXR_DAILY_REFERENCE_PLUS_500BPS','2026-12-16',$3::jsonb)",
    [testId2,developerId,JSON.stringify([{...usdSnapshot[0],settlement_currency:"cad"}])],
  ),
  /inconsistent or below the minimum retained margin/,
  "a local-currency checkout must not accept a settlement currency different from the charge currency",
);

await assert.rejects(
  db.query(
    "SELECT public.tester_tip_create_ledger($1,$2,1000,180,67,1247,'usd',160,1.33,'ECB_EXR_DAILY_REFERENCE_PLUS_500BPS','2026-12-16',$3::jsonb)",
    [testId,developerId,JSON.stringify([{...usdSnapshot[0],processing_rate_bps:301}])],
  ),
  /exact processing allowance rule is not enabled/,
  "the ledger RPC must reject a quote whose saved percentage differs from the current verified rule, even when the rule ID is unchanged",
);

await db.query(
  "UPDATE playtested_studios.tester_tips SET status='paid',stripe_charge_id='ch_test',actual_processing_fee_pence=20,processing_fee_reconciliation_status='reconciled',processing_tester_refund_status='not_required',processing_developer_refund_status='not_required',processing_application_fee_offset_status='not_required' WHERE id=$1",
  [gbpTipId],
);
const standardMarker = await db.query(
  "SELECT standard_managed_tip FROM playtested_studios.tester_tips WHERE id=$1",
  [gbpTipId],
);
assert.equal(standardMarker.rows[0].standard_managed_tip, true,
  "new local-currency ledger rows must carry the Standard-managed reconciliation marker");

const legacyTipId = "60000000-0000-4000-8000-000000000001";
await db.query(
  `INSERT INTO playtested_studios.tester_tips (
    id,test_id,playtest_id,developer_id,tester_id,tip_amount_pence,
    platform_fee_pence,processing_fee_allowance_pence,application_fee_amount_pence,
    total_amount_pence,currency,minimum_platform_retained_minor,
    minimum_margin_fx_rate,minimum_margin_fx_source,fee_rules_snapshot,status,paid_at
  ) VALUES ($1,$2,$3,$4,$5,1000,100,0,100,1100,'gbp',100,1,'GBP_FIXED','[]'::jsonb,'paid',now())`,
  [legacyTipId,testId,playtestId,developerId,testerId],
);

await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [testerId]);
const currencyTotals = await db.query(
  "SELECT currency,total_tip_amount_pence,tip_count FROM public.get_my_tester_tip_totals() ORDER BY currency",
);
assert.deepEqual(currencyTotals.rows.map(row => ({
  currency:row.currency,
  total:Number(row.total_tip_amount_pence),
  count:Number(row.tip_count),
})),[
  {currency:"gbp",total:2000,count:2},
  {currency:"usd",total:3800,count:1},
],"tester tip totals must keep each currency separate instead of adding unlike currencies");
const held = await db.query("SELECT * FROM public.admin_list_unreconciled_tester_tips()");
assert.ok(held.rows.some(row=>row.tip_id===gbpTipId && row.reason.includes("Platform application-fee settlement/refund reconciliation not complete")));
assert.ok(held.rows.some(row=>row.tip_id===usdTipId),
  "new Standard-managed local-currency tips must remain inside the release pause guard");
assert.ok(!held.rows.some(row=>row.tip_id===legacyTipId),
  "historical Express/legacy tips must not block the Standard-managed release pause guard");

await db.query(
  "UPDATE playtested_studios.tester_tips SET platform_fee_balance_transaction_id='txn_platform_fee',platform_fee_settlement_currency='gbp',platform_fee_settlement_status='reconciled',platform_fee_net_gbp_minor=100 WHERE id=$1",
  [gbpTipId],
);
const clear = await db.query("SELECT * FROM public.admin_list_unreconciled_tester_tips()");
assert.ok(!clear.rows.some(row=>row.tip_id===gbpTipId),
  "a fully reconciled payment with at least £1.00 actual platform net must clear the release pause guard");
assert.ok(clear.rows.some(row=>row.tip_id===usdTipId),
  "an unreconciled Standard-managed payment in another currency must still hold the release pause");
assert.ok(!clear.rows.some(row=>row.tip_id===legacyTipId),
  "legacy historical payment remains excluded after reconciliation checks are rerun");

const privileges = await db.query(`
  SELECT
    has_function_privilege('service_role','public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,text,integer,numeric,text,date,jsonb)','EXECUTE') AS service_create,
    has_function_privilege('anon','public.tester_tip_create_ledger(uuid,uuid,integer,integer,integer,integer,text,integer,numeric,text,date,jsonb)','EXECUTE') AS anon_create,
    has_function_privilege('service_role','public.tester_tip_get_checkout_recovery_v2(uuid,uuid)','EXECUTE') AS service_recovery,
    has_function_privilege('anon','public.tester_tip_get_checkout_recovery_v2(uuid,uuid)','EXECUTE') AS anon_recovery
`);
assert.deepEqual(privileges.rows[0],{
  service_create:true,anon_create:false,service_recovery:true,anon_recovery:false,
});

const webhookSource = await readFile(new URL(
  "../app/api/stripe/webhook/route.ts", import.meta.url,
), "utf8");
assert.match(webhookSource, /chargeCurrency !== ledgerCurrency/,
  "webhook reconciliation must compare Stripe charge currency with the explicit ledger currency");
assert.match(webhookSource, /minimum_platform_retained_minor/,
  "webhook fee-overrun protection must use the currency-specific minimum retained margin");
assert.match(webhookSource, /reconcileTesterTipPlatformFeeSettlement/,
  "webhook must audit the platform-side ApplicationFee and refund BalanceTransactions");
assert.match(webhookSource, /platform_fee_net_gbp_minor: platformNetGbpMinor/,
  "webhook must record actual GBP net after platform fee and refund transactions");
assert.match(webhookSource, /platform_fee_refund_balance_transactions: \[\.\.\.refundEntries, \.\.\.fxEntries\]/,
  "webhook must retain the refund and platform FX transaction evidence");
assert.doesNotMatch(webhookSource, /chargeCurrency !== "gbp"/,
  "the connected-account fee reconciliation must not hard-code GBP for local-currency ledgers");

console.log("Tester-tip local-currency ledger and platform settlement migration tests passed.");
await db.close();
