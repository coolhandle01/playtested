import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";
import { PGlite } from "@electric-sql/pglite";

const migration = await readFile(new URL(
  "../supabase/migrations/20261127120000_tester_tip_webhook_ordering_notifications.sql", import.meta.url,
), "utf8");
const reconciliationMigration = await readFile(new URL(
  "../supabase/migrations/20261127100000_tester_tip_payment_reconciliation_hardening.sql", import.meta.url,
), "utf8");
const cardCountryMigration = await readFile(new URL(
  "../supabase/migrations/20261214096300_tester_tip_card_issuing_country.sql", import.meta.url,
), "utf8");
const checkoutRecoveryMigration = await readFile(new URL(
  "../supabase/migrations/20261127130000_tester_tip_checkout_recovery.sql", import.meta.url,
), "utf8");
const disputeLedgerMigration = await readFile(new URL(
  "../supabase/migrations/20261214095400_tester_tip_dispute_ledger.sql", import.meta.url,
), "utf8");
const refundLedgerMigration = await readFile(new URL(
  "../supabase/migrations/20261214095500_tester_tip_refund_ledger.sql", import.meta.url,
), "utf8");
const disputeAssessmentMigration = await readFile(new URL(
  "../supabase/migrations/20261214095700_tester_tip_dispute_fee_assessment.sql", import.meta.url,
), "utf8");
const baseSchema = `
  CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
  CREATE SCHEMA auth;
  CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT null::uuid $$;
  CREATE TABLE public.profiles(id uuid PRIMARY KEY);
  CREATE TABLE public.community_playtests(id uuid PRIMARY KEY,developer_id uuid NOT NULL,title text NOT NULL);
  CREATE TABLE public.community_game_tests(id uuid PRIMARY KEY,playtest_id uuid NOT NULL);
  CREATE TABLE public.notifications(
    id bigserial PRIMARY KEY,recipient_id uuid NOT NULL,kind text NOT NULL,title text NOT NULL,
    message text NOT NULL,href text,entity_type text,entity_id uuid,dedupe_key text NOT NULL,
    UNIQUE(recipient_id,dedupe_key)
  );
  CREATE FUNCTION public._create_notification(
    p_recipient uuid,p_kind text,p_title text,p_message text,p_href text,
    p_entity_type text,p_entity_id uuid,p_dedupe_key text
  ) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  DECLARE v_id bigint;
  BEGIN
    INSERT INTO public.notifications(recipient_id,kind,title,message,href,entity_type,entity_id,dedupe_key)
    VALUES(p_recipient,p_kind,p_title,p_message,p_href,p_entity_type,p_entity_id,p_dedupe_key)
    ON CONFLICT(recipient_id,dedupe_key) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NULL THEN SELECT id INTO v_id FROM public.notifications WHERE recipient_id=p_recipient AND dedupe_key=p_dedupe_key; END IF;
    RETURN v_id;
  END; $$;
  CREATE SCHEMA playtested_studios;
  CREATE TABLE playtested_studios.tester_tips(
    id uuid PRIMARY KEY,test_id uuid NOT NULL,playtest_id uuid NOT NULL,developer_id uuid NOT NULL,tester_id uuid NOT NULL,
    tip_amount_pence integer NOT NULL,platform_fee_pence integer NOT NULL,total_amount_pence integer NOT NULL,
    status text NOT NULL CHECK(status IN ('pending','checkout_created','payment_failed','paid','failed','expired','refunded','partially_refunded','disputed')),
    refunded_amount_pence integer NOT NULL DEFAULT 0,
    fee_rules_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
    stripe_checkout_session_id text UNIQUE,stripe_payment_intent_id text UNIQUE,stripe_charge_id text,
    stripe_connected_account_id text,paid_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
  );
  CREATE FUNCTION public.tester_tip_mark_expired(p_tip_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER AS $$ SELECT $$;
  CREATE FUNCTION public.tester_tip_mark_paid(p_tip_id uuid,p_session_id text,p_payment_intent_id text)
  RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO '' AS $$
  BEGIN
    UPDATE playtested_studios.tester_tips SET status='paid',
      stripe_checkout_session_id=coalesce(stripe_checkout_session_id,p_session_id),
      stripe_payment_intent_id=coalesce(stripe_payment_intent_id,p_payment_intent_id),
      paid_at=coalesce(paid_at,clock_timestamp())
    WHERE id=p_tip_id AND status IN ('pending','checkout_created','payment_failed','paid')
      AND (stripe_checkout_session_id IS NULL OR stripe_checkout_session_id=p_session_id)
      AND (p_payment_intent_id IS NULL OR stripe_payment_intent_id IS NULL OR stripe_payment_intent_id=p_payment_intent_id);
    IF NOT FOUND THEN RAISE EXCEPTION 'Tip payment conflict.'; END IF;
  END; $$;
  CREATE FUNCTION public.tester_tip_mark_refund(
    p_tip_id uuid,p_payment_intent_id text,p_charge_id text,p_refunded_amount_pence integer,p_charge_amount_pence integer
  ) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    UPDATE playtested_studios.tester_tips
    SET status=CASE WHEN p_refunded_amount_pence>=p_charge_amount_pence THEN 'refunded' ELSE 'partially_refunded' END,
      refunded_amount_pence=greatest(0,p_refunded_amount_pence),
      stripe_payment_intent_id=coalesce(stripe_payment_intent_id,p_payment_intent_id),stripe_charge_id=p_charge_id
    WHERE id=p_tip_id AND (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id=p_payment_intent_id);
  $$;
  CREATE FUNCTION public.tester_tip_mark_disputed(p_tip_id uuid,p_payment_intent_id text,p_charge_id text)
  RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO '' AS $$
    UPDATE playtested_studios.tester_tips SET status='disputed',
      stripe_payment_intent_id=coalesce(stripe_payment_intent_id,p_payment_intent_id),stripe_charge_id=p_charge_id
    WHERE id=p_tip_id AND (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id=p_payment_intent_id);
  $$;
  CREATE FUNCTION public._notify_paid_tester_tip() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
  BEGIN
    IF OLD.status IS DISTINCT FROM 'paid' AND NEW.status='paid' THEN
      PERFORM public._create_notification(NEW.tester_id,'tester_tip_received','Tip received','Tip message',
        '/tester','playtest',NEW.playtest_id,'tester-tip:paid:'||NEW.id::text);
    END IF;
    RETURN NEW;
  END; $$;
  CREATE TRIGGER tester_tip_paid_notification AFTER UPDATE OF status ON playtested_studios.tester_tips
  FOR EACH ROW EXECUTE FUNCTION public._notify_paid_tester_tip();
`;

const webhookSource = await readFile(new URL("../app/api/stripe/webhook/route.ts", import.meta.url), "utf8");
const webhookJs = ts.transpileModule(webhookSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const feeSource = await readFile(new URL("../lib/tester-tips/processing-fee.ts", import.meta.url), "utf8");
const feeJs = ts.transpileModule(feeSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const feeExports = {};
new Function("exports", feeJs)(feeExports);
const disputeFeeJs = ts.transpileModule(await readFile(new URL(
  "../lib/tester-tips/dispute-fees.ts", import.meta.url,
), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const disputeFeeExports = {};
new Function("exports", disputeFeeJs)(disputeFeeExports);
const settlementCurrencyJs = ts.transpileModule(await readFile(new URL(
  "../lib/tester-tips/settlement-currency.ts", import.meta.url,
), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const settlementCurrencyExports = {};
new Function("exports", settlementCurrencyJs)(settlementCurrencyExports);

assert.equal(feeExports.convertBalanceFeeToChargeMinorUnits(87, "gbp", "gbp", null), 87,
  "GBP settlement requires no exchange rate");
assert.equal(feeExports.convertBalanceFeeToChargeMinorUnits(131, "usd", "gbp", 1.3), 101,
  "settlement minor units convert back by dividing by Stripe's source-to-destination rate and round up");
assert.equal(feeExports.convertBalanceFeeToChargeMinorUnits(100, "usd", "gbp", 1.25), 80,
  "an exact converted penny amount is not rounded up twice");
assert.throws(() => feeExports.convertBalanceFeeToChargeMinorUnits(131, "usd", "gbp", null), /exchange rate/);
assert.deepEqual(
  feeExports.calculateStripeChargeFeeBreakdown({
    balanceFeeMinor: 200,
    settlementCurrency: "gbp",
    chargeCurrency: "gbp",
    exchangeRate: null,
    feeDetails: [
      { amount: 150, currency: "gbp", type: "stripe_fee", description: "Card processing fee" },
      { amount: 50, currency: "gbp", type: "stripe_fee", description: "Currency conversion fee" },
    ],
    separateFxTransactions: [],
    chargeId: "ch_test",
  }),
  { processingFeeChargeMinor: 200, fxFeeChargeMinor: 0, totalFeeChargeMinor: 200, requiresManualReview: true },
  "arbitrary fee descriptions that suggest FX trigger manual review instead of guessed classification",
);

assert.deepEqual(
  feeExports.calculateStripeChargeFeeBreakdown({
    balanceFeeMinor: 150,
    settlementCurrency: "gbp",
    chargeCurrency: "gbp",
    exchangeRate: null,
    feeDetails: [{ amount: 150, currency: "gbp", type: "stripe_fee", description: "Card processing fee" }],
    separateFxTransactions: [{
      amount: -25, currency: "gbp", type: "stripe_fx_fee", source: "ch_test",
    }],
    chargeId: "ch_test",
  }),
  { processingFeeChargeMinor: 150, fxFeeChargeMinor: 0, totalFeeChargeMinor: 150, requiresManualReview: true },
  "standalone FX fee balance transactions block automatic reimbursement until verified",
);

assert.deepEqual(
  feeExports.calculateStripeChargeFeeBreakdown({
    balanceFeeMinor: 125,
    settlementCurrency: "usd",
    chargeCurrency: "gbp",
    exchangeRate: 1.25,
    feeDetails: [{ amount: 125, currency: "usd", type: "stripe_fee", description: "Card processing fee" }],
    separateFxTransactions: [],
    chargeId: "ch_test",
  }),
  { processingFeeChargeMinor: 100, fxFeeChargeMinor: 0, totalFeeChargeMinor: 100, requiresManualReview: true },
  "cross-currency settlement is held for manual review even when Stripe's fee description does not identify FX",
);

assert.throws(
  () => feeExports.calculateStripeChargeFeeBreakdown({
    balanceFeeMinor: 10, settlementCurrency: "gbp", chargeCurrency: "gbp",
    exchangeRate: null, feeDetails: [],
    separateFxTransactions: [{ amount: -5, currency: "gbp", type: "adjustment", source: "ch_test" }],
    chargeId: "ch_test",
  }),
  /ambiguous standalone FX fee/,
  "unexpected standalone fee transaction shapes fail closed",
);

assert.equal(feeExports.availableApplicationFeeRefund(101, 150, 80), 70,
  "refund is capped to the currently unrefunded application fee");
assert.equal(feeExports.availableApplicationFeeRefund(101, 150, 150), 0,
  "a fully refunded application fee has no remaining refund capacity");

assert.deepEqual(
  feeExports.calculateUnusedAllowanceReturn(20, 1150, 0, 220, 50),
  { refundPence: 20, manualReview: false },
  "the developer allowance return is permitted only when both matching Stripe refund ledgers have capacity",
);
assert.deepEqual(
  feeExports.calculateUnusedAllowanceReturn(20, 1150, 1140, 220, 50),
  { refundPence: 0, manualReview: true },
  "an existing customer refund that leaves insufficient charge capacity blocks the paired return",
);
assert.deepEqual(
  feeExports.calculateUnusedAllowanceReturn(20, 1150, 0, 220, 210),
  { refundPence: 0, manualReview: true },
  "insufficient application-fee capacity blocks the paired developer refund",
);
assert.deepEqual(
  feeExports.calculateUnusedAllowanceReturn(0, 1150, 1150, 220, 220),
  { refundPence: 0, manualReview: false },
  "no unused allowance requires no paired refund",
);
assert.throws(
  () => feeExports.calculateUnusedAllowanceReturn(20, 100, 101, 220, 0),
  /refunds above the original amount/,
);

assert.deepEqual(
  feeExports.calculateProcessingAllowanceReconciliation(50, 70),
  { testerReimbursementPence: 50, unusedAllowancePence: 20, shortfallPence: 0 },
  "a £0.50 actual fee reimburses the tester and returns £0.20 unused allowance to the developer",
);
assert.deepEqual(
  feeExports.calculateProcessingAllowanceReconciliation(90, 70),
  { testerReimbursementPence: 70, unusedAllowancePence: 0, shortfallPence: 20 },
  "an actual fee above allowance never consumes the platform fee and records the shortfall",
);
assert.deepEqual(
  feeExports.calculateProcessingAllowanceReconciliation(0, 70),
  { testerReimbursementPence: 0, unusedAllowancePence: 70, shortfallPence: 0 },
  "a zero Stripe fee returns the entire allowance",
);
assert.throws(
  () => feeExports.calculateProcessingAllowanceReconciliation(-1, 70),
  /Invalid processing-fee reconciliation amounts/,
);
assert.deepEqual(
  feeExports.calculateProcessingAllowanceReconciliationWithMinimum(200, 150, 150),
  {
    testerReimbursementPence: 200, unusedAllowancePence: 0, shortfallPence: 0,
    platformFeeAbsorbedPence: 50, platformFeeRetainedPence: 100, canReconcileAutomatically: true,
  },
  "an allowance overrun may use the platform fee only down to the £1 retained target",
);
assert.equal(
  feeExports.calculateProcessingAllowanceReconciliationWithMinimum(201, 150, 150).canReconcileAutomatically,
  false,
  "a one-penny breach of the £1 floor must stop automated refunds",
);


function createHarness() {
  const db = new PGlite();
  const paymentIntentTips = new Map();
  const stripeRequests = [];
  const feeRecords = [];
  const ledgerAudits = [];
  const disputeRecords = [];
  const webhookSecrets = [];
  let applicationFee = null;
  let applicationFeeRefundEmptyMore = false;
  let charge = null;
  let chargeRefunds = [];
  let disputeRows = null;
  let balanceTransaction = null;
  let fxFeeTransactions = [];
  let platformFxFeeTransactions = [];
  const platformBalanceTransactions = new Map();
  const stripeGetRequests = [];
  let refundSequence = 1;
  let refundStatuses = [];
  let lastRpcError = null;
  let webhookExports;

  const admin = {
    schema(name) {
      if (name !== "playtested_studios") throw new Error(`Unexpected schema ${name}`);
      return {
        from(table) {
          if (table !== "tester_tips") throw new Error(`Unexpected table ${table}`);
          return {
            select() {
              return {
                eq() {
                  return {
                    async maybeSingle() {
                      return { data: {
                        processing_fee_allowance_pence: 150,
                        platform_fee_pence: 150,
                        application_fee_amount_pence: 300,
                        total_amount_pence: 1150,
                        currency: "gbp",
                        minimum_platform_retained_minor: 100,
                        fee_rules_snapshot: [{ settlement_currency: "gbp" }],
                      }, error: null };
                    },
                  };
                },
              };
            },
            update(values) {
              ledgerAudits.push(structuredClone(values));
              return { eq: async () => ({ error: null }) };
            },
          };
        },
      };
    },
    async rpc(name, args) {
      if (name === "tester_tip_set_processing_refund_leg") {
        feeRecords.push(structuredClone(args));
        return { data: null, error: null };
      }
      if (name === "tester_tip_record_processing_fee_refund") {
        feeRecords.push(structuredClone(args));
        return { data: null, error: null };
      }
      if (name === "tester_tip_record_actual_stripe_fees") {
        feeRecords.push(structuredClone(args));
        return { data: null, error: null };
      }
      if (name === "tester_tip_record_dispute_assessment") {
        disputeRecords.push(structuredClone(args));
        const values = Object.values(args);
        try {
          await db.query(`SELECT public.${name}(${values.map((_, index) => `$${index + 1}`).join(",")})`, values);
          return { data: null, error: null };
        } catch (error) {
          return { data: null, error };
        }
      }
      if (name === "tester_tip_record_dispute") {
        disputeRecords.push(structuredClone(args));
        const values = Object.values(args);
        try {
          await db.query(`SELECT public.${name}(${values.map((_, index) => `$${index + 1}`).join(",")})`, values);
          return { data: null, error: null };
        } catch (error) {
          return { data: null, error };
        }
      }
      const values = Object.values(args);
      try {
        await db.query(`SELECT public.${name}(${values.map((_, index) => `$${index + 1}`).join(",")})`, values);
        return { data: null, error: null };
      } catch (error) {
        lastRpcError = `${name}: ${error instanceof Error ? error.message : String(error)}`;
        return { data: null, error };
      }
    },
  };

  const mockRequire = name => {
    if (name === "next/server") return { NextResponse: { json: (body, init) => Response.json(body, init) } };
    if (name === "@/lib/tester-tips/processing-fee") return feeExports;
    if (name === "@/lib/tester-tips/dispute-fees") return disputeFeeExports;
    if (name === "@/lib/tester-tips/settlement-currency") return settlementCurrencyExports;
    if (name !== "@/lib/tester-tips/server") throw new Error(`Unexpected import ${name}`);
    return {
      createAdminClient: () => admin,
      verifyStripeWebhook: (_rawBody, _signature, secret) => {
        webhookSecrets.push(secret);
        return true;
      },
      stripeV1Get: async (path, connectedAccountId) => {
        const cleanPath = decodeURIComponent(path);
        stripeGetRequests.push({ path: cleanPath, connectedAccountId });
        if (cleanPath.startsWith("balance_transactions?")) {
          const query = new URLSearchParams(cleanPath.split("?")[1]);
          const isConnectedAccount = Boolean(connectedAccountId);
          const sourceId = query.get("source");
          if (isConnectedAccount) {
            assert.equal(sourceId, "ch_fee_test", "connected-account FX lookup must be scoped to the charge");
          } else {
            const isApplicationFeeSource = sourceId === "fee_test";
            const isApplicationFeeRefundSource = (applicationFee?.refunds?.data ?? [])
              .some(refund => refund.id === sourceId);
            assert.ok(isApplicationFeeSource || isApplicationFeeRefundSource,
              "platform FX lookup must be scoped to the ApplicationFee or one of its actual refunds");
          }
          assert.equal(query.get("type"), "stripe_fx_fee", "FX lookup must request Stripe's dedicated FX fee type");
          assert.equal(query.get("limit"), "100", "FX lookup must use bounded pagination");
          const rows = (isConnectedAccount ? fxFeeTransactions : platformFxFeeTransactions)
            .filter(row => row.source === query.get("source"));
          const startingAfter = query.get("starting_after");
          const cursor = startingAfter ? rows.findIndex(row => row.id === startingAfter) : -1;
          const start = cursor + 1;
          const data = rows.slice(start, start + 100);
          return { data, has_more: start + data.length < rows.length };
        }
        if (cleanPath.startsWith("disputes?")) return { data: disputeRows ?? [], has_more: false };
        if (cleanPath.startsWith("payment_intents/")) {
          const id = cleanPath.split("/")[1].split("?")[0];
          return { metadata: { tester_tip_id: paymentIntentTips.get(id) } };
        }
        if (cleanPath.startsWith("charges/") && cleanPath.includes("/refunds?")) {
          const query = new URLSearchParams(cleanPath.split("?")[1]);
          const startingAfter = query.get("starting_after");
          const cursor = startingAfter ? chargeRefunds.findIndex(refund => refund.id === startingAfter) : -1;
          const start = cursor + 1;
          const data = chargeRefunds.slice(start, start + 100);
          return { data, has_more: start + data.length < chargeRefunds.length };
        }
        if (cleanPath.startsWith("charges/")) return charge;
        if (cleanPath.startsWith("balance_transactions/")) {
          const id = cleanPath.split("/")[1];
          return platformBalanceTransactions.get(id) ?? balanceTransaction;
        }
        if (/^application_fees\/[^/]+$/.test(cleanPath)) return applicationFee;
        if (cleanPath.startsWith("application_fees/") && cleanPath.includes("/refunds?")) {
          const query = new URLSearchParams(cleanPath.split("?")[1]);
          const startingAfter = query.get("starting_after");
          const all = applicationFee.refunds.data;
          if (applicationFeeRefundEmptyMore) return { data: [], has_more: true };
          const cursor = startingAfter ? all.findIndex(refund => refund.id === startingAfter) : -1;
          const start = cursor + 1;
          const data = all.slice(start, start + 100);
          return { data, has_more: start + data.length < all.length };
        }
        throw new Error(`Unexpected Stripe GET ${path}`);
      },
      stripePostForm: async (path, values, key, connectedAccountId) => {
        stripeRequests.push({ path, values: structuredClone(values), key, connectedAccountId });
        const amount = Number(values.amount);
        const isChargeRefund = path.startsWith("charges/");
        const refund = {
          id: `${isChargeRefund ? "re" : "fr"}_ordering_${refundSequence++}`,
          amount,
          status: refundStatuses.length ? refundStatuses.shift() : "succeeded",
          metadata: {
            tester_tip_id: values["metadata[tester_tip_id]"],
            purpose: values["metadata[purpose]"],
          },
        };
        if (isChargeRefund) {
          charge.amount_refunded = (charge.amount_refunded ?? 0) + amount;
          chargeRefunds.unshift(refund);
        } else {
          refund.currency = applicationFee.currency;
          refund.balance_transaction = `txn_platform_refund_${refund.id}`;
          platformBalanceTransactions.set(refund.balance_transaction, {
            id: refund.balance_transaction, type: "application_fee_refund", source: refund.id,
            amount: -amount, fee: 0, net: -amount, currency: applicationFee.currency, fee_details: [],
          });
          applicationFee.amount_refunded += amount;
          applicationFee.refunds.data.unshift(refund);
        }
        return refund;
      },
    };
  };

  return {
    db,
    paymentIntentTips,
    stripeRequests,
    feeRecords,
    ledgerAudits,
    disputeRecords,
    webhookSecrets,
    get lastRpcError() { return lastRpcError; },
    get webhook() { return webhookExports; },
    setApplicationFeeRefundEmptyMore(value) { applicationFeeRefundEmptyMore = value; },
    setApplicationFee(value) {
      applicationFee = value;
      platformBalanceTransactions.clear();
      if (!applicationFee.balance_transaction) applicationFee.balance_transaction = "txn_platform_fee";
      platformBalanceTransactions.set(applicationFee.balance_transaction, {
        id: applicationFee.balance_transaction, type: "application_fee", source: applicationFee.id,
        amount: Number(applicationFee.amount), fee: 0, net: Number(applicationFee.amount),
        currency: applicationFee.currency, fee_details: [],
      });
      for (const refund of applicationFee.refunds?.data ?? []) {
        if (refund.status === "succeeded" && !refund.balance_transaction) {
          refund.currency = applicationFee.currency;
          refund.balance_transaction = `txn_platform_refund_${refund.id}`;
          platformBalanceTransactions.set(refund.balance_transaction, {
            id: refund.balance_transaction, type: "application_fee_refund", source: refund.id,
            amount: -Number(refund.amount), fee: 0, net: -Number(refund.amount),
            currency: applicationFee.currency, fee_details: [],
          });
        }
      }
    },
    setCharge(value) { charge = value; },
    setRefundStatuses(value) { refundStatuses = [...value]; },
    setChargeRefunds(value) { chargeRefunds = value; },
    get chargeRefunds() { return chargeRefunds; },
    setDisputeRows(value) { disputeRows = value; },
    get disputeRowsUnset() { return disputeRows === null; },
    setBalanceTransaction(value) { balanceTransaction = value; },
    setFxFeeTransactions(value) { fxFeeTransactions = value; },
    setPlatformFxFeeTransactions(value) { platformFxFeeTransactions = value; },
    stripeGetRequests,
    async init({ migrate = true } = {}) {
      await db.exec(baseSchema);
      await db.exec(reconciliationMigration);
      await db.exec(cardCountryMigration);
      if (migrate) {
        await db.exec(migration);
        await db.exec(checkoutRecoveryMigration);
        await db.exec(disputeLedgerMigration);
        await db.exec(disputeAssessmentMigration);
        await db.exec(refundLedgerMigration);
      }
      const source = webhookJs;
      webhookExports = {};
      new Function("exports", "require", source)(webhookExports, mockRequire);
    },
  };
}

const developerId = "90000000-0000-4000-8000-000000000001";
const testerId = "90000000-0000-4000-8000-000000000002";
const testId = "10000000-0000-4000-8000-000000000001";
const playtestId = "20000000-0000-4000-8000-000000000001";
const accountId = "acct_test123";

async function addTip(harness, id, status = "checkout_created") {
  const actualTestId = `10000000-0000-4000-8000-${id.slice(-12)}`;
  const actualPlaytestId = `20000000-0000-4000-8000-${id.slice(-12)}`;
  const actualTesterId = `30000000-0000-4000-8000-${id.slice(-12)}`;
  await harness.db.query("INSERT INTO public.profiles(id) VALUES($1)", [actualTesterId]);
  await harness.db.query("INSERT INTO public.community_playtests(id,developer_id,title) VALUES($1,$2,'Test game')", [actualPlaytestId, developerId]);
  await harness.db.query("INSERT INTO public.community_game_tests(id,playtest_id) VALUES($1,$2)", [actualTestId, actualPlaytestId]);
  await harness.db.query(
    "INSERT INTO playtested_studios.tester_tips(id,test_id,playtest_id,developer_id,tester_id,tip_amount_pence,platform_fee_pence,total_amount_pence,status,stripe_connected_account_id,fee_rules_snapshot) VALUES($1,$2,$3,$4,$5,1000,150,1150,$6,$7,'[{\"settlement_currency\":\"gbp\"}]'::jsonb)",
    [id, actualTestId, actualPlaytestId, developerId, actualTesterId, status, accountId],
  );
  return { id, testId: actualTestId, playtestId: actualPlaytestId, testerId: actualTesterId };
}

async function deliver(harness, type, object, account = accountId) {
  if (type.startsWith("charge.dispute.") && harness.disputeRowsUnset) {
    harness.setDisputeRows([{
      ...object,
      created: Number(object.created ?? 100),
      payment_method_details: object.payment_method_details ?? { type: "card" },
      evidence_details: object.evidence_details ?? {
        submission_count: 0, submission_method: null, has_evidence: false,
      },
    }]);
  }
  const event = { type, created: 200, ...(account ? { account } : {}), data: { object } };
  return harness.webhook.POST(new Request("https://playtested.test/api/stripe/webhook", {
    method: "POST", headers: { "stripe-signature": "mock-signature" }, body: JSON.stringify(event),
  }));
}

function completedSession(tip, suffix, paymentIntentId) {
  return {
    object: "checkout.session", id: `cs_${suffix}`, payment_status: "paid",
    payment_intent: paymentIntentId, metadata: { tester_tip_id: tip.id },
  };
}

async function tipState(db, tipId) {
  return (await db.query(
    "SELECT status,paid_at,stripe_checkout_session_id,stripe_payment_intent_id FROM playtested_studios.tester_tips WHERE id=$1",
    [tipId],
  )).rows[0];
}

process.env.STRIPE_CONNECT_WEBHOOK_SECRET = "whsec_test_connect";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_platform";

// Legacy refund-before-completion state: the refund RPC changed status but did
// not mark paid_at. After the forward migration, the retried completion event
// records payment while preserving the refund and emits exactly one notice.
{
  const h = createHarness();
  await h.init({ migrate: false });
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000001");
  await h.db.query("UPDATE playtested_studios.tester_tips SET stripe_payment_intent_id='pi_legacy',stripe_charge_id='ch_legacy' WHERE id=$1", [tip.id]);
  await h.db.query("SELECT public.tester_tip_mark_refund($1,$2,$3,$4,$5)", [tip.id, "pi_legacy", "ch_legacy", 1150, 1150]);
  assert.equal((await tipState(h.db, tip.id)).paid_at, null);
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications")).rows[0].count, 0);
  await h.db.exec(migration);
  // Apply the newer dispute ledger before replaying legacy-account dispute events.
  await h.db.exec(disputeLedgerMigration);
  await h.db.exec(disputeAssessmentMigration);
  h.paymentIntentTips.set("pi_legacy", tip.id);
  assert.equal((await deliver(h, "checkout.session.completed", completedSession(tip, "legacy", "pi_legacy"))).status, 200);
  assert.equal((await deliver(h, "checkout.session.completed", completedSession(tip, "legacy", "pi_legacy"))).status, 200);
  const state = await tipState(h.db, tip.id);
  assert.equal(state.status, "refunded");
  assert.ok(state.paid_at);
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].count, 1);
  assert.equal((await h.db.query("SELECT title FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].title, "£10.00 tip received!");
  // A stale partial refund and a later dispute cannot downgrade the full refund.
  // The webhook verifies the dispute against Stripe's charge-level dispute history.
  h.setDisputeRows([{ id: "dp_legacy", created: 1, status: "needs_response", evidence_details: { submission_count: 0, has_evidence: false }, payment_method_details: { type: "card" } }]);
  assert.equal((await deliver(h, "charge.refunded", {
    object: "charge", id: "ch_legacy", payment_intent: "pi_legacy", amount: 1150, amount_refunded: 500, metadata: {},
  })).status, 200);
  assert.equal((await deliver(h, "charge.dispute.created", {
    object: "dispute", id: "dp_legacy", payment_intent: "pi_legacy", charge: "ch_legacy", status: "needs_response",
  })).status, 200);
  const afterStaleEvents = await tipState(h.db, tip.id);
  assert.equal(afterStaleEvents.status, "refunded");
  assert.equal((await h.db.query("SELECT refunded_amount_pence FROM playtested_studios.tester_tips WHERE id=$1", [tip.id])).rows[0].refunded_amount_pence, 1150);
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].count, 1);
  await h.db.close();
}

// Refund arrives first after the migration, then the completion event and both
// events are retried. Final state and notification count remain stable.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000002");
  const pi = "pi_refund_first";
  h.paymentIntentTips.set(pi, tip.id);
  const refund = { object: "charge", id: "ch_refund_first", payment_intent: pi, amount: 1150, amount_refunded: 1150, metadata: {} };
  for (let i = 0; i < 2; i++) assert.equal((await deliver(h, "charge.refunded", refund)).status, 200);
  for (let i = 0; i < 2; i++) assert.equal((await deliver(h, "checkout.session.completed", completedSession(tip, "refund_first", pi))).status, 200);
  const state = await tipState(h.db, tip.id);
  assert.equal(state.status, "refunded");
  assert.ok(state.paid_at);
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].count, 1);
  await h.db.close();
}

// Dispute arrives first. Completion confirms payment without clearing the
// disputed state; duplicate dispute/completion events do not duplicate notice.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000003");
  const pi = "pi_dispute_first";
  h.paymentIntentTips.set(pi, tip.id);
  const dispute = { object: "dispute", id: "dp_dispute_first", payment_intent: pi, charge: "ch_dispute_first", status: "needs_response" };
  for (let i = 0; i < 2; i++) assert.equal((await deliver(h, "charge.dispute.created", dispute)).status, 200);
  for (let i = 0; i < 2; i++) assert.equal((await deliver(h, "checkout.session.completed", completedSession(tip, "dispute_first", pi))).status, 200);
  const state = await tipState(h.db, tip.id);
  assert.equal(state.status, "disputed");
  assert.ok(state.paid_at);
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].count, 1);
  await h.db.close();
}

// Completion first, then refund/dispute: later state changes do not retrigger
// the paid notification because paid_at only transitions from null once.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000004");
  const pi = "pi_payment_first";
  h.paymentIntentTips.set(pi, tip.id);
  assert.equal((await deliver(h, "checkout.session.completed", completedSession(tip, "payment_first", pi))).status, 200);
  assert.equal((await deliver(h, "charge.refunded", {
    object: "charge", id: "ch_payment_first", payment_intent: pi, amount: 1150, amount_refunded: 100, metadata: {},
  })).status, 200);
  assert.equal((await deliver(h, "charge.dispute.created", {
    object: "dispute", id: "dp_payment_first", payment_intent: pi, charge: "ch_payment_first", status: "needs_response",
  })).status, 200);
  assert.equal((await deliver(h, "checkout.session.expired", {
    object: "checkout.session", id: "cs_payment_first", metadata: { tester_tip_id: tip.id },
  })).status, 200, "a late expiry event is session-bound and idempotent after payment/refund/dispute events");
  const state = await tipState(h.db, tip.id);
  assert.equal(state.status, "disputed");
  assert.ok(state.paid_at);
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].count, 1);
  await h.db.close();
}

// Partial refund arrives before completion. The specific partial-refund state
// remains intact, while payment confirmation still emits one paid notification.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000005");
  const pi = "pi_partial_refund_first";
  h.paymentIntentTips.set(pi, tip.id);
  assert.equal((await deliver(h, "charge.refunded", {
    object: "charge", id: "ch_partial_first", payment_intent: pi, amount: 1150, amount_refunded: 100, metadata: {},
  })).status, 200);
  assert.equal((await deliver(h, "checkout.session.completed", completedSession(tip, "partial_first", pi))).status, 200);
  assert.equal((await tipState(h.db, tip.id)).status, "partially_refunded");
  assert.equal((await h.db.query("SELECT count(*)::int AS count FROM public.notifications WHERE recipient_id=$1", [tip.testerId])).rows[0].count, 1);
  await h.db.close();
}

function feeFixture({ settlementCurrency, fee, exchangeRate, amountRefunded = 0, cardCountry = "US" }) {
  return {
    charge: {
      payment_intent: "pi_fee_test", balance_transaction: "txn_fee_test", currency: "gbp",
      amount: 1150, amount_refunded: 0, application_fee: "fee_test",
      payment_method_details: { type: "card", card: { country: cardCountry } },
    },
    balance: {
      currency: settlementCurrency,
      exchange_rate: exchangeRate,
      fee: fee,
      fee_details: [{ type: "stripe_fee", amount: fee, currency: settlementCurrency }],
    },
    applicationFee: {
      id: "fee_test", amount: 300, amount_refunded: amountRefunded, currency: "gbp",
      balance_transaction: "txn_platform_fee",
      charge: "ch_fee_test", account: accountId,
      refunds: {
        object: "list",
        data: amountRefunded > 0 ? [{
          id: "fr_prior_refund", amount: amountRefunded, status: "succeeded",
          metadata: { purpose: "prior_refund" },
        }] : [],
        has_more: false,
      },
    },
  };
}

async function runFeeEvent(h, fixture, tipId = "00000000-0000-4000-8000-000000000099") {
  h.setCharge(fixture.charge);
  h.setBalanceTransaction(fixture.balance);
  h.setApplicationFee(fixture.applicationFee);
  h.paymentIntentTips.set("pi_fee_test", tipId);
  return deliver(h, "application_fee.created", {
    object: "application_fee", id: "fee_test", account: accountId, charge: "ch_fee_test", amount: 300,
  }, undefined);
}

// Stripe's actual card issuing country is persisted on the tip, independently
// of the tester payout country or any country chosen in a sandbox UI.
{
  const h = createHarness();
  await h.init();
  const tipId = "00000000-0000-4000-8000-000000000096";
  await addTip(h, tipId);
  const f = feeFixture({
    settlementCurrency: "gbp", fee: 87, exchangeRate: null, cardCountry: "CA",
  });
  h.setPlatformFxFeeTransactions([
    { id: "txn_platform_fx_base", type: "stripe_fx_fee", source: "fee_test", amount: -1, fee: 0, net: -1, currency: "gbp", fee_details: [] },
    { id: "txn_platform_fx_tester_refund", type: "stripe_fx_fee", source: "fr_ordering_1", amount: -2, fee: 0, net: -2, currency: "gbp", fee_details: [] },
    { id: "txn_platform_fx_allowance_refund", type: "stripe_fx_fee", source: "fr_ordering_3", amount: -3, fee: 0, net: -3, currency: "gbp", fee_details: [] },
  ]);
  const countryResponse = await runFeeEvent(h, f, tipId);
  assert.equal(countryResponse.status, 200, h.lastRpcError ?? "Stripe card-country reconciliation failed.");
  let stored = (await h.db.query(
    "SELECT stripe_card_country,stripe_card_country_recorded_at FROM playtested_studios.tester_tips WHERE id=$1",
    [tipId],
  )).rows[0];
  assert.equal(stored.stripe_card_country, "CA",
    "the connected-account Charge's Stripe-reported card country is stored");
  assert.ok(stored.stripe_card_country_recorded_at,
    "the card-country evidence is timestamped");
  const platformAudit = h.ledgerAudits.find(
    row => row.platform_fee_settlement_status === "reconciled",
  );
  assert.ok(platformAudit,
    "the platform ApplicationFee and its successful refund BalanceTransactions are reconciled");
  assert.equal(Number(platformAudit.platform_fee_net_gbp_minor), 144,
    "actual GBP platform net includes FX fees on the original ApplicationFee and both refund legs");

  // Delivery retries with the same Stripe country are idempotent.
  assert.equal((await runFeeEvent(h, f, tipId)).status, 200);
  stored = (await h.db.query(
    "SELECT stripe_card_country FROM playtested_studios.tester_tips WHERE id=$1",
    [tipId],
  )).rows[0];
  assert.equal(stored.stripe_card_country, "CA");

  // A later conflicting value must not overwrite the original Stripe evidence.
  const conflicting = feeFixture({
    settlementCurrency: "gbp", fee: 87, exchangeRate: null, cardCountry: "US",
  });
  assert.equal((await runFeeEvent(h, conflicting, tipId)).status, 500);
  stored = (await h.db.query(
    "SELECT stripe_card_country FROM playtested_studios.tester_tips WHERE id=$1",
    [tipId],
  )).rows[0];
  assert.equal(stored.stripe_card_country, "CA",
    "a conflicting replay is rejected and the original country remains unchanged");
  await h.db.close();
}

// A separate Stripe FX-fee Balance Transaction is queried in the connected
// account context and blocks all automatic refund legs until its amount/currency
// can be reconciled using verified Stripe semantics.
{
  const h = createHarness();
  await h.init();
  const tipId = "00000000-0000-4000-8000-000000000091";
  await addTip(h, tipId);
  const f = feeFixture({ settlementCurrency: "eur", fee: 87, exchangeRate: 1.15 });
  h.setFxFeeTransactions([{
    id: "txn_fx_fee_1", type: "stripe_fx_fee", amount: 12, currency: "eur",
    source: "ch_fee_test", exchange_rate: null,
  }]);
  assert.equal((await runFeeEvent(h, f, tipId)).status, 200);
  assert.equal(h.stripeRequests.length, 0, "no refund is issued when a separate FX fee needs review");
  assert.deepEqual(h.feeRecords.filter(row => row.p_leg).map(row => [row.p_leg,row.p_status]), [
    ["tester","manual_review"],
    ["developer","manual_review"],
    ["application_fee_offset","manual_review"],
  ], "all refund legs are explicitly held for manual review");
  const fxRequest = h.stripeGetRequests.find(row => row.path.startsWith("balance_transactions?"));
  assert.ok(fxRequest, "the dedicated FX-fee balance transaction endpoint is queried");
  assert.equal(fxRequest.connectedAccountId, accountId,
    "the FX-fee query runs in the connected Standard account context");
  await h.db.close();
}

// FX-fee pagination follows every page and does not issue refunds if a later
// page contains a separate FX fee.
{
  const h = createHarness();
  await h.init();
  const tipId = "00000000-0000-4000-8000-000000000090";
  await addTip(h, tipId);
  const f = feeFixture({ settlementCurrency: "eur", fee: 87, exchangeRate: 1.15 });
  h.setFxFeeTransactions([
    ...Array.from({ length: 100 }, (_, index) => ({
      id: `txn_fx_unrelated_${index}`, type: "stripe_fx_fee", amount: 1, currency: "eur",
      source: "ch_fee_test",
    })),
    { id: "txn_fx_fee_late", type: "stripe_fx_fee", amount: 12, currency: "eur", source: "ch_fee_test" },
  ]);
  assert.equal((await runFeeEvent(h, f, tipId)).status, 200);
  const fxRequests = h.stripeGetRequests.filter(row => row.path.startsWith("balance_transactions?"));
  assert.equal(fxRequests.length, 2, "FX fee results are paginated until has_more is false");
  assert.ok(fxRequests[1].path.includes("starting_after=txn_fx_unrelated_99"));
  assert.equal(h.stripeRequests.length, 0, "later-page FX fees also block automatic refunds");
  assert.ok(h.feeRecords.filter(row => row.p_leg).every(row => row.p_status === "manual_review"));
  await h.db.close();
}

// BalanceTransaction.fee contains the application fee as well as Stripe's
// own cost. The webhook must reimburse only the itemized processing component.
{
  const h = createHarness();
  await h.init();
  const tipId = "00000000-0000-4000-8000-000000000088";
  await addTip(h, tipId);
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  f.balance.fee = 387;
  f.balance.fee_details.push({
    type: "application_fee", amount: 300, currency: "gbp", description: "Playtested application fee",
  });
  assert.equal((await runFeeEvent(h, f, tipId)).status, 200);
  assert.equal(h.stripeRequests[0].values.amount, "87",
    "only Stripe's actual processing cost is reimbursed, not the £3 application fee");
  assert.equal(h.ledgerAudits[0].actual_processing_fee_settlement_minor, 87);
  assert.equal(h.ledgerAudits[0].actual_fx_fee_settlement_minor, 0);
  assert.equal(h.ledgerAudits[0].fee_settlement_currency, "gbp");
  assert.equal(h.ledgerAudits[0].platform_fee_retained_pence, 150);
  await h.db.close();
}

// GBP settlement uses the itemized Stripe fee as-is. Duplicate delivery finds
// the tagged fee refund and records it again without creating a second refund.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null, amountRefunded: 20 });
  await addTip(h, "00000000-0000-4000-8000-000000000099");
  assert.equal((await runFeeEvent(h, f)).status, 200);
  assert.equal((await runFeeEvent(h, f)).status, 200);
  assert.equal(h.stripeRequests.length, 3);
  assert.equal(h.stripeRequests[0].values.amount, "87");
  assert.equal(h.stripeRequests[0].values["metadata[tester_tip_id]"], "00000000-0000-4000-8000-000000000099");
  assert.match(h.stripeRequests[1].path, /^charges\//);
  assert.equal(h.stripeRequests[1].values.amount, "63");
  assert.equal(h.stripeRequests[1].connectedAccountId, accountId);
  assert.equal(h.stripeRequests[2].values.amount, "63");
  assert.equal(h.feeRecords.length, 11, "duplicate delivery re-records the fee snapshot and three confirmed ledger legs without issuing duplicate Stripe refunds");
  assert.ok(h.feeRecords.some(row => row.p_leg === "tester" && row.p_status === "succeeded"),
    "the original tester reimbursement remains recorded as succeeded");
  assert.deepEqual(h.feeRecords.slice(-3).map(row => [row.p_leg,row.p_status]), [
    ["tester","succeeded"],["developer","succeeded"],["application_fee_offset","succeeded"],
  ], "the resumed reconciliation completes the tester reimbursement, developer refund and application-fee offset");
  await h.db.close();
}

// A matching refund can be on a later page; an older webhook retry must find
// it instead of issuing another partial refund after the idempotency window.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  f.applicationFee.refunds.data = Array.from({ length: 100 }, (_, index) => ({
    id: `fr_unrelated_${index}`, amount: 1, status: "failed", metadata: { purpose: "unrelated" },
  }));
  f.applicationFee.refunds.data.push({
    id: "fr_existing_tip", amount: 87,
    metadata: { tester_tip_id: "00000000-0000-4000-8000-000000000096", purpose: "tester_tip_processing_fee_offset" },
  });
  f.applicationFee.amount_refunded = 87;
  const tipId = "00000000-0000-4000-8000-000000000096";
  await addTip(h, tipId);
  h.setCharge(f.charge);
  h.setBalanceTransaction(f.balance);
  h.setApplicationFee(f.applicationFee);
  h.paymentIntentTips.set("pi_fee_test", tipId);
  assert.equal((await deliver(h, "application_fee.created", {
    object: "application_fee", id: "fee_test", account: accountId, charge: "ch_fee_test", amount: 150,
  }, undefined)).status, 200);
  assert.equal(h.stripeRequests.length, 2, "the existing tester reimbursement is not repeated, but the other two legs still run");
  assert.equal(h.stripeRequests[0].values["metadata[purpose]"], "tester_tip_unused_allowance_return");
  assert.ok(h.feeRecords.some(row => row.p_leg === "tester"), "tester reimbursement ledger leg is recorded");
  await h.db.close();
}

// Stripe claiming that more ApplicationFee refunds exist while returning
// an empty page is incomplete evidence. The webhook must not mark the platform
// settlement reconciled or acknowledge the event as successful.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  const tipId = "00000000-0000-4000-8000-000000000097";
  await addTip(h, tipId);
  h.setCharge(f.charge);
  h.setBalanceTransaction(f.balance);
  h.setApplicationFee(f.applicationFee);
  h.setApplicationFeeRefundEmptyMore(true);
  h.paymentIntentTips.set("pi_fee_test", tipId);
  const response = await deliver(h, "application_fee.created", {
    object: "application_fee", id: "fee_test", account: accountId, charge: "ch_fee_test", amount: 150,
  }, undefined);
  assert.equal(response.status, 500,
    "incomplete Stripe ApplicationFee refund pagination must fail the webhook so Stripe can retry");
  assert.ok(!h.ledgerAudits.some(row => row.platform_fee_settlement_status === "reconciled"),
    "the platform ApplicationFee must remain unreconciled while its refund listing is incomplete");
  await h.db.close();
}

// USD settlement has a valid exchange rate, but cross-currency settlement
// is still held for manual review until the full FX and payout cost is verified.
// No automatic refund may be issued from a processing-fee-only conversion.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "usd", fee: 131, exchangeRate: 1.3, amountRefunded: 80 });
  const tipId = "00000000-0000-4000-8000-000000000098";
  await addTip(h, tipId);
  assert.equal((await runFeeEvent(h, f, tipId)).status, 200);
  assert.equal(h.stripeRequests.length, 0, "cross-currency settlement is held without automatic refunds");
  assert.deepEqual(h.feeRecords.filter(row => row.p_leg).map(row => [row.p_leg, row.p_status]), [
    ["tester", "manual_review"],
    ["developer", "manual_review"],
    ["application_fee_offset", "manual_review"],
  ]);
  await h.db.close();
}

// A fee description suggesting FX is not a structured Stripe FX category.
// Hold all reimbursement legs for manual review rather than guessing.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 100, exchangeRate: null });
  await addTip(h, "00000000-0000-4000-8000-000000000095");
  f.balance.fee_details.push({
    type: "stripe_fee", amount: 13, currency: "gbp", description: "Currency conversion fee",
  });
  assert.equal((await runFeeEvent(h, f, "00000000-0000-4000-8000-000000000095")).status, 200);
  assert.equal(h.stripeRequests.length, 0, "no refund is issued from an unverified FX description");
  assert.deepEqual(h.feeRecords.filter(row => row.p_leg).map(row => [row.p_leg,row.p_status]), [
    ["tester","manual_review"],
    ["developer","manual_review"],
    ["application_fee_offset","manual_review"],
  ]);
  await h.db.close();
}

// Existing customer refunds can exhaust connected-account charge capacity.
// In that case no developer refund is attempted and both matched legs require review.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  await addTip(h, "00000000-0000-4000-8000-000000000092");
  f.charge.amount_refunded = 1100;
  h.setCharge(f.charge);
  h.setChargeRefunds([{
    id: "re_customer_existing", amount: 1100, status: "succeeded",
    metadata: { purpose: "customer_refund" },
  }]);
  assert.equal((await runFeeEvent(h, f, "00000000-0000-4000-8000-000000000092")).status, 200);
  assert.equal(h.stripeRequests.length, 1, "only the tester reimbursement is allowed");
  assert.deepEqual(h.feeRecords.slice(-2).map(row => [row.p_leg,row.p_status]), [
    ["developer","manual_review"],["application_fee_offset","manual_review"],
  ]);
  await h.db.close();
}

// A tester reimbursement that Stripe initially marks pending resumes the
// remaining legs when the application-fee refund.updated event confirms success.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  await addTip(h, "00000000-0000-4000-8000-000000000094");
  h.setRefundStatuses(["pending"]);
  assert.equal((await runFeeEvent(h, f, "00000000-0000-4000-8000-000000000094")).status, 200);
  assert.equal(h.stripeRequests.length, 1);
  const testerRefund = f.applicationFee.refunds.data[0];
  assert.equal(testerRefund.status, "pending");
  testerRefund.status = "succeeded";
  assert.equal((await deliver(h, "application_fee.refund.updated", {
    object: "fee_refund", id: testerRefund.id, fee: "fee_test", amount: 87,
    currency: "gbp", status: "succeeded", metadata: testerRefund.metadata,
  })).status, 200);
  assert.equal(h.stripeRequests.length, 3);
  assert.ok(h.feeRecords.some(row => row.p_leg === "tester" && row.p_status === "succeeded"),
    "the tester reimbursement is confirmed before the remaining legs resume");
  assert.deepEqual(h.feeRecords.slice(-3).map(row => [row.p_leg,row.p_status]), [
    ["developer","succeeded"],["application_fee_offset","pending"],["application_fee_offset","succeeded"],
  ], "the resumed reconciliation completes the developer refund and application-fee offset");
  await h.db.close();
}

// The parent application_fee.refunded event must also resume reconciliation.
// Stripe sends this event separately from application_fee.refund.updated.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  await addTip(h, "00000000-0000-4000-8000-000000000089");
  h.setRefundStatuses(["pending"]);
  assert.equal((await runFeeEvent(h, f, "00000000-0000-4000-8000-000000000089")).status, 200);
  assert.equal(h.stripeRequests.length, 1);
  const testerRefund = f.applicationFee.refunds.data[0];
  testerRefund.status = "succeeded";
  assert.equal((await deliver(h, "application_fee.refunded", {
    object: "application_fee", id: "fee_test", account: accountId,
    charge: "ch_fee_test", amount: 300, amount_refunded: 87,
  }, undefined)).status, 200);
  assert.equal(h.webhookSecrets.at(-1), "whsec_test_platform",
    "application_fee.refunded must be verified with the platform webhook secret");
  assert.equal(h.stripeRequests.length, 3,
    "the parent fee-refunded event resumes the developer return and matching fee offset");
  const finalLegStatuses = new Map(h.feeRecords.filter(row => row.p_leg).map(row => [row.p_leg,row.p_status]));
  assert.deepEqual([...finalLegStatuses.entries()].sort(), [
    ["application_fee_offset","succeeded"],["developer","succeeded"],["tester","succeeded"],
  ], "all three reconciliation legs finish successfully after the parent fee-refunded event");
  await h.db.close();
}

// A pending connected-account charge refund does not trigger its matching
// application-fee offset until Stripe confirms that charge refund succeeded.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "gbp", fee: 87, exchangeRate: null });
  await addTip(h, "00000000-0000-4000-8000-000000000093");
  h.setRefundStatuses(["succeeded","pending"]);
  assert.equal((await runFeeEvent(h, f, "00000000-0000-4000-8000-000000000093")).status, 200);
  assert.equal(h.stripeRequests.length, 2);
  const developerRefund = h.chargeRefunds[0];
  assert.equal(developerRefund.status, "pending");
  developerRefund.status = "succeeded";
  assert.equal((await deliver(h, "refund.updated", {
    object: "refund", id: developerRefund.id, charge: "ch_fee_test",
    amount: 63, currency: "gbp", status: "succeeded", metadata: developerRefund.metadata,
  })).status, 200);
  assert.equal(h.stripeRequests.length, 3);
  assert.equal(h.stripeRequests[2].values["metadata[purpose]"], "tester_tip_unused_allowance_offset");
  await h.db.close();
}

// A missing conversion rate fails closed: no application-fee refund is sent.
{
  const h = createHarness();
  await h.init();
  const f = feeFixture({ settlementCurrency: "usd", fee: 131, exchangeRate: null });
  await addTip(h, "00000000-0000-4000-8000-000000000097");
  assert.equal((await runFeeEvent(h, f, "00000000-0000-4000-8000-000000000097")).status, 500);
  assert.equal(h.stripeRequests.length, 0);
  assert.equal(h.feeRecords.length, 0);
  await h.db.close();
}



 // A charge refund event retrieves every page, not just the embedded recent refunds.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000007");
  const pi = "pi_refund_pages";
  h.paymentIntentTips.set(pi, tip.id);
  h.setChargeRefunds(Array.from({ length: 105 }, (_, index) => ({
    id: `re_page_${index}`, amount: 1, currency: "gbp", status: "succeeded",
  })));
  const response = await deliver(h, "charge.refunded", {
    object: "charge", id: "ch_refund_pages", payment_intent: pi,
    amount: 1150, amount_refunded: 105, metadata: {},
  });
  assert.equal(response.status, 200);
  const count = (await h.db.query(
    "SELECT count(*)::int AS count FROM playtested_studios.tester_tip_refunds WHERE tester_tip_id=$1",
    [tip.id],
  )).rows[0].count;
  assert.equal(count, 105, "all Stripe refund pages should be persisted");
  await h.db.close();
}

// Dispute creation and closure persist lifecycle status and identifiers idempotently.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000006");
  const pi = "pi_dispute_lifecycle";
  h.paymentIntentTips.set(pi, tip.id);
  const created = {
    object: "dispute", id: "dp_lifecycle", payment_intent: pi,
    charge: "ch_lifecycle", status: "needs_response",
  };
  h.setDisputeRows([{
    id: "dp_lifecycle", created: 10, status: "won",
    payment_method_details: { type: "card" },
    evidence_details: { submission_count: 1, submission_method: "manual", has_evidence: true },
  }]);
  assert.equal((await deliver(h, "charge.dispute.created", created)).status, 200);
  assert.equal((await deliver(h, "charge.dispute.created", created)).status, 200);
  const closed = { ...created, status: "won" };
  assert.equal((await deliver(h, "charge.dispute.closed", closed)).status, 200);
  assert.equal(h.disputeRecords.length, 3);
  assert.equal(h.disputeRecords[0].p_dispute_id, "dp_lifecycle");
  assert.equal(h.disputeRecords[0].p_dispute_status, "needs_response");
  assert.equal(h.disputeRecords[1].p_dispute_status, "needs_response");
  assert.equal(h.disputeRecords[0].p_countered_fee_eligible, undefined,
    "created events must not run the final countered-fee assessment");
  assert.equal(h.disputeRecords[2].p_dispute_status, "won");
  assert.equal(h.disputeRecords[2].p_countered_fee_reason, "fee_returned_won",
    "closed events must assess fee eligibility using the final outcome");
  assert.ok(h.disputeRecords[2].p_dispute_closed_at);
  assert.equal((await deliver(h, "charge.dispute.updated", { ...created, status: "under_review" })).status, 200);
  assert.equal((await deliver(h, "charge.dispute.funds_withdrawn", { ...created, status: "lost" })).status, 200);
  assert.equal((await deliver(h, "charge.dispute.funds_reinstated", { ...created, status: "won" })).status, 200);
  assert.equal(h.disputeRecords.length, 6);
  assert.equal(h.disputeRecords[3].p_countered_fee_eligible, undefined,
    "updated events must not overwrite the final fee assessment");
  assert.equal(h.disputeRecords[4].p_countered_fee_eligible, undefined,
    "funds-withdrawn events must not overwrite the final fee assessment");
  assert.equal(h.disputeRecords[5].p_countered_fee_eligible, undefined,
    "funds-reinstated events must not overwrite the final fee assessment");
  assert.equal(h.disputeRecords[5].p_dispute_status, "won");
  await h.db.close();
}

// Countered-fee assessment uses the dispute's position across the full charge history.
{
  const h = createHarness();
  await h.init();
  const tip = await addTip(h, "00000000-0000-4000-8000-000000000008");
  const pi = "pi_dispute_fee_assessment";
  h.paymentIntentTips.set(pi, tip.id);
  h.setDisputeRows([
    { id: "dp_older", created: 10, status: "won" },
    {
      id: "dp_assessed", created: 20, status: "lost",
      payment_method_details: { type: "card" },
      evidence_details: { submission_count: 1, submission_method: "manual", has_evidence: true },
    },
  ]);
  const response = await deliver(h, "charge.dispute.closed", {
    object: "dispute", id: "dp_assessed", payment_intent: pi,
    charge: "ch_dispute_fee_assessment", status: "lost",
  });
  assert.equal(response.status, 200);
  const assessment = h.disputeRecords[0];
  assert.equal(assessment.p_countered_fee_eligible, true);
  assert.equal(assessment.p_countered_fee_reason, "fee_applies");
  assert.equal(assessment.p_dispute_index_on_charge, 1);
  assert.equal(assessment.p_payment_method_type, "card");
  assert.equal(assessment.p_evidence_submission_count, 1);
  assert.equal(assessment.p_evidence_submission_method, "manual");
  assert.equal(assessment.p_has_evidence, true);
  assert.equal(assessment.p_dispute_fee_pence, null, "never infer a negotiated fee amount");
  const persisted = (await h.db.query(
    "SELECT stripe_countered_fee_eligible,stripe_countered_fee_reason,stripe_dispute_index_on_charge,stripe_dispute_payment_method_type,stripe_dispute_evidence_submission_count,stripe_dispute_evidence_submission_method,stripe_dispute_has_evidence FROM playtested_studios.tester_tips WHERE id=$1",
    [tip.id],
  )).rows[0];
  assert.deepEqual(persisted, {
    stripe_countered_fee_eligible: true,
    stripe_countered_fee_reason: "fee_applies",
    stripe_dispute_index_on_charge: 1,
    stripe_dispute_payment_method_type: "card",
    stripe_dispute_evidence_submission_count: 1,
    stripe_dispute_evidence_submission_method: "manual",
    stripe_dispute_has_evidence: true,
  }, "the assessment RPC persists evidence and eligibility to the database");
  assert.equal((await deliver(h, "charge.dispute.funds_reinstated", {
    object: "dispute", id: "dp_assessed", payment_intent: pi,
    charge: "ch_dispute_fee_assessment", status: "won",
  })).status, 200);
  const afterReinstatement = (await h.db.query(
    "SELECT stripe_countered_fee_eligible,stripe_countered_fee_reason,stripe_dispute_index_on_charge FROM playtested_studios.tester_tips WHERE id=$1",
    [tip.id],
  )).rows[0];
  assert.deepEqual(afterReinstatement, {
    stripe_countered_fee_eligible: true,
    stripe_countered_fee_reason: "fee_applies",
    stripe_dispute_index_on_charge: 1,
  }, "funds reinstated lifecycle events must not overwrite the closed-event assessment");
  await h.db.close();
}

console.log("Tester-tip webhook ordering, notification idempotency and Stripe processing-fee tests passed.");
