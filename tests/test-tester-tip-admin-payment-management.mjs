import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [route, component] = await Promise.all([
  read("../app/api/admin/payment-management/route.ts"),
  read("../app/components/AdminPaymentManagement.tsx"),
]);

assert.match(route, /stripe_payment_intent_id,stripe_charge_id/,
  "the admin-only report must retrieve the Stripe references for historical payment investigation");
assert.match(route, /stripePaymentIntentId: row\.stripe_payment_intent_id \?\? null/,
  "the report must expose the saved PaymentIntent reference");
assert.match(route, /stripeChargeId: row\.stripe_charge_id \?\? null/,
  "the report must expose the saved Charge reference when available");
assert.match(component, /stripePaymentIntentId: string \| null/);
assert.match(component, /stripeChargeId: string \| null/);
assert.match(component, /Stripe references/);
assert.match(component, /<code>\{tip\.stripePaymentIntentId\}<\/code>/,
  "the admin must be able to identify a historical payment in Stripe Dashboard");
assert.match(component, /<code>\{tip\.stripeChargeId\}<\/code>/);
assert.match(component, /Not recorded/);
assert.match(route, /settlement_currency/,
  "the admin report must expose the settlement currency used to select each pricing rule");
assert.match(route, /ACCOUNT_VERIFIED\|STRIPE_SUPPORT_CASE/,
  "the admin report must only mark dated account or Stripe support evidence as verified");
assert.match(component, /settlementCurrency: string/,
  "the admin pricing-rule model must carry the settlement currency");
assert.match(component, /Settlement currency/,
  "the admin pricing table must show settlement currency separately from charge currency");
assert.match(component, /moneyInCurrency\(rule\.processingFixedPence, rule\.chargeCurrency\)/,
  "fixed processing costs must be displayed in the rule's charge currency");

assert.match(route, /select\("id,status,created_at,currency,/,
  "the admin API must fetch the currency stored on each tip before formatting or grouping values");
assert.match(route, /standard_managed_tip,platform_fee_balance_transaction_id/,
  "the admin release count must use the Standard marker and platform ApplicationFee evidence");
assert.match(route, /row\.standard_managed_tip === true/,
  "legacy Express payments must not be counted as unreconciled Standard tips");
assert.match(route, /row\.platform_fee_settlement_status !== "reconciled"/,
  "the admin release count must include platform ApplicationFee settlement status");
assert.match(route, /row\.processing_fee_reconciliation_status !== "reconciled"/,
  "the admin release count must require the exact reconciled state, including shortfall records");
assert.doesNotMatch(route, /processing_fee_reconciliation_status !== "shortfall"/,
  "shortfall records must not be treated as clear for unpausing");
assert.match(route, /platform_fee_net_gbp_minor/,
  "the admin release count must check actual GBP platform net margin");
assert.match(route, /const currencyGroups = new Map/,
  "settled financial amounts must be grouped by currency before aggregation");
assert.match(route, /currencyTotals/,
  "the admin API must return separate totals for each currency");
assert.doesNotMatch(route, /tipRewardsPence: sum\(settled/,
  "the admin API must not add together minor units from different currencies");
assert.match(component, /Settled payment totals by currency/,
  "the admin page must label and display financial totals by currency");
assert.ok(component.includes("moneyInCurrency(tip.tipAmountPence,tip.currency)"),
  "each payment row must display amounts in its stored charge currency");

assert.match(route, /verifiedPlatformMarginGbpMinor/,
  "the admin report must expose audited net GBP margin after application-fee refunds and actual Stripe fees");
assert.match(route, /verifiedPlatformMarginTips/,
  "the admin report must show how many Standard-managed tips contribute to verified net margin");
assert.match(component, /Verified net platform margin/,
  "the admin screen must show actual retained GBP separately from gross local-currency fees");

assert.match(route, /const signedMinor = \(value: unknown\)/,
  "negative actual net platform margin values must remain signed rather than being clamped to zero");
assert.match(route, /total \+ signedMinor\(row\.platform_fee_net_gbp_minor\)/,
  "the verified net GBP margin total must retain negative values");

console.log("PASS admin payment report exposes historical Stripe PaymentIntent and Charge references for reconciliation.");
