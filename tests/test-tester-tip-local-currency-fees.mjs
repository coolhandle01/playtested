import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import * as currency from "../lib/tester-tips/currency.mjs";

const source = await readFile(new URL("../lib/tester-tips/local-currency-fees.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
runInNewContext(compiled, {
  module: loaded,
  exports: loaded.exports,
  require: (name) => {
    if (name === "./currency.mjs") return currency;
    throw new Error(`Unexpected local-currency-fees dependency: ${name}`);
  },
});

const convertRules = loaded.exports.convertGbpFeeRulesToChargeCurrency;
const convertSurcharge = loaded.exports.convertGbpSurchargeToChargeCurrency;
const getBounds = loaded.exports.getLocalTipAmountBounds;

const gbpRules = [
  { rule_order: 1, from_pence: 0, to_pence: 1000, fee_type: "fixed", fee_value: 150 },
  { rule_order: 2, from_pence: 1000, to_pence: 1500, fee_type: "percentage", fee_value: 2000 },
  { rule_order: 3, from_pence: 1500, to_pence: 2500, fee_type: "percentage", fee_value: 500 },
  { rule_order: 4, from_pence: 2500, to_pence: null, fee_type: "percentage", fee_value: 1000 },
];

assert.deepEqual(
  JSON.parse(JSON.stringify(convertRules(gbpRules, "gbp", 1))),
  gbpRules,
  "GBP fee rules must remain unchanged",
);

const usdFxQuote = { rate: 1.33, source: "ECB_EXR_DAILY_REFERENCE_PLUS_500BPS", verifiedAt: "2026-12-16T00:00:00Z" };
const usdRules = convertRules(gbpRules, "usd", usdFxQuote);
assert.deepEqual(usdRules.map(rule => ({
  from: rule.from_pence, to: rule.to_pence, type: rule.fee_type, value: rule.fee_value,
})), [
  { from: 0, to: 1330, type: "fixed", value: 200 },
  { from: 1330, to: 1995, type: "percentage", value: 2000 },
  { from: 1995, to: 3325, type: "percentage", value: 500 },
  { from: 3325, to: null, type: "percentage", value: 1000 },
], "GBP thresholds and fixed fees must convert to USD minor units while percentage rates stay unchanged");

assert.equal(convertSurcharge(20, "usd", usdFxQuote), 27,
  "the GBP EEA surcharge must be converted conservatively into USD minor units");
assert.deepEqual(JSON.parse(JSON.stringify(getBounds("gbp", 1))), { minimumTipMinor: 500, maximumTipMinor: 3000 });
assert.deepEqual(JSON.parse(JSON.stringify(getBounds("usd", 1.33))), { minimumTipMinor: 634, maximumTipMinor: 3800 },
  "local tip limits must preserve the GBP £5 to £30 range using the unbuffered reference rate");
assert.deepEqual(JSON.parse(JSON.stringify(getBounds("huf", 450))), { minimumTipMinor: 214286, maximumTipMinor: 1285714 },
  "HUF two-decimal charge amounts with whole-unit payout restrictions must still use the correct Stripe minor-unit conversion");

assert.throws(() => convertRules(gbpRules, "usd", { rate: 0, source: "ECB", verifiedAt: "2026-12-16T00:00:00Z" }), /valid charge currency and FX rate/);
assert.throws(() => getBounds("usd", Number.NaN), /valid charge currency and FX rate/);

console.log("Tester-tip local-currency fee conversion tests passed.");
