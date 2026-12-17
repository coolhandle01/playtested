import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const api = await readFile(new URL(
  "../app/api/admin/payment-management/pricing-rules/route.ts", import.meta.url,
), "utf8");
const paymentReport = await readFile(new URL(
  "../app/api/admin/payment-management/route.ts", import.meta.url,
), "utf8");
const component = await readFile(new URL(
  "../app/components/AdminPaymentManagement.tsx", import.meta.url,
), "utf8");

assert.match(api, /requireAdmin/,
  "pricing-rule changes must require an administrator session");
assert.match(api, /hasTrustedOrigin\(request\)/,
  "pricing-rule writes must enforce a trusted request origin");
assert.match(api, /getTesterTipChargeCurrency\(payoutCountry\)/,
  "the server must derive the allowed charge currency from the supported payout country");
assert.match(api, /settlementCurrency !== chargeCurrency/,
  "automatic pricing rules must not enable a mismatched settlement currency");
assert.match(api, /isDatedVerificationReference\(verificationReference\)/,
  "enabled pricing must require dated Stripe account or support evidence");
assert.match(api, /verificationNotes\.length < 10/,
  "enabled pricing must include explanatory verification notes");
assert.match(api, /processingRateBps\) \+ Number\(fxRateBps\) >= 10000/,
  "combined processing and FX rates must remain below 100 percent");
assert.match(api, /upsert\(/,
  "administrators must be able to create or update a corridor rule without a code deployment");
assert.match(api, /onConflict: "payout_country,charge_currency,settlement_currency,card_origin"/,
  "pricing rules must be unique for each payout, charge, settlement and card-origin corridor");
assert.match(api, /updated_by: user\.id/,
  "pricing rule changes must record the administrator who made them");
assert.match(paymentReport, /verification_notes/,
  "the read-only payment report must return the pricing evidence notes");
assert.match(component, /Add processing pricing rule/,
  "the admin payment panel must expose the rule editor");
assert.match(component, /Enable this rule for checkout/,
  "the admin payment panel must make the enable state explicit");
assert.match(component, /Dated verification reference/,
  "the admin payment panel must collect dated verification evidence");
assert.match(component, /function updatePricingNumber[\s\S]*verificationReference: ""[\s\S]*enabled: false/,
  "changing any configured rate must clear old verification evidence and disable the rule");
assert.match(component, /TESTER_TIP_PAYOUT_COUNTRY_GROUPS\.map/,
  "the editor must offer only the supported payout countries");

assert.match(api, /const isRecord = \(value: unknown\): value is Record<string, unknown>/,
  "the parsed JSON body must be narrowed before reading pricing fields");
assert.match(api, /MAX_DATABASE_INTEGER/,
  "fixed fee minor units must fit the database integer column");
assert.ok(component.includes("!/^\\d+$/.test(value)"),
  "numeric fee fields must reject non-digits and allow whole-number minor units");

console.log("Admin tester-tip pricing rule editor and security validation tests passed.");
