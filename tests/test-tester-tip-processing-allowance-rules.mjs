import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";


async function loadTs(path, dependencies = {}) {
  const source = await readFile(new URL(path, import.meta.url), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  runInNewContext(compiled, {
    module: loaded,
    exports: loaded.exports,
    require: name => {
      if (Object.hasOwn(dependencies, name)) return dependencies[name];
      throw new Error("Unexpected TypeScript dependency: " + name);
    },
  });
  return loaded.exports;
}

const feeHelpers = await loadTs("../lib/tester-tips/processing-fee.ts");
const allowanceHelpers = await loadTs("../lib/tester-tips/processing-allowance.ts", {
  "@/lib/tester-tips/processing-fee": feeHelpers,
});
const calculateAllowance = allowanceHelpers.calculateTesterTipProcessingAllowancePence;
const supportedCountryHelpers = await loadTs("../lib/tester-tips/supported-countries.ts");
const cardOriginHelpers = await loadTs("../lib/tester-tips/card-origin.ts", {
  "@/lib/tester-tips/supported-countries": supportedCountryHelpers,
});
const getCardOrigin = cardOriginHelpers.getTesterTipCardOriginPricingGroup;

const verifiedUkRule = {
  payout_country: "GB", charge_currency: "gbp", settlement_currency: "gbp", card_origin: "unknown",
  processing_rate_bps: 315, processing_fixed_pence: 20,
  fx_rate_bps: 0, fx_fixed_pence: 0,
  enabled: true, verification_reference: "ACCOUNT_VERIFIED:2026-12-16:Stripe GB online international card pricing",
};
const ukAllowance = calculateAllowance(1000, 100, verifiedUkRule);
assert.equal(ukAllowance, 57,
  "the processing allowance must gross up for the percentage fee on its own Checkout line");
assert.throws(
  () => calculateAllowance(1000, 100, { ...verifiedUkRule, verification_reference: "just checked" }),
  /dated account or Stripe support evidence/,
  "the application must reject an enabled rule without a dated account or Stripe support reference",
);
const ukFullCheckoutAmount = 1000 + 100 + ukAllowance;
assert.equal(ukFullCheckoutAmount, 1157);
assert.ok(ukAllowance >= Math.ceil(ukFullCheckoutAmount * 315 / 10000) + 20,
  "the allowance must cover Stripe's percentage and fixed fee on the full amount charged");

const fxRule = {
  ...verifiedUkRule,
  processing_rate_bps: 315, processing_fixed_pence: 20,
  fx_rate_bps: 200, fx_fixed_pence: 5,
};
const combinedAllowance = calculateAllowance(1000, 100, fxRule);
const combinedFullAmount = 1000 + 100 + combinedAllowance;
const combinedActualFees =
  Math.ceil(combinedFullAmount * 315 / 10000) + 20 +
  Math.ceil(combinedFullAmount * 200 / 10000) + 5;
assert.equal(combinedAllowance, 88,
  "processing and FX allowances must both be grossed up on the full Checkout amount");
assert.ok(combinedAllowance >= combinedActualFees,
  "both independently rounded percentage fees must be covered");

const countryCorridors = [
  { name:"US domestic", rule:{ ...verifiedUkRule, payout_country:"US", settlement_currency:"usd", processing_rate_bps:290, processing_fixed_pence:30, fx_rate_bps:100 }, expected:77 },
  { name:"US international", rule:{ ...verifiedUkRule, payout_country:"US", settlement_currency:"usd", processing_rate_bps:440, processing_fixed_pence:30, fx_rate_bps:100 }, expected:96 },
  { name:"Canada domestic", rule:{ ...verifiedUkRule, payout_country:"CA", settlement_currency:"cad", processing_rate_bps:290, processing_fixed_pence:25, fx_rate_bps:200 }, expected:85 },
  { name:"Canada international", rule:{ ...verifiedUkRule, payout_country:"CA", settlement_currency:"cad", processing_rate_bps:370, processing_fixed_pence:25, fx_rate_bps:200 }, expected:95 },
];
for (const corridor of countryCorridors) {
  assert.equal(calculateAllowance(1000, 100, corridor.rule), corridor.expected,
    corridor.name + " gross-up for a £10 reward and £1 Playtested fee");
}

const fixedOnlyRule = {
  ...verifiedUkRule,
  processing_rate_bps: 0, processing_fixed_pence: 20,
  fx_rate_bps: 0, fx_fixed_pence: 0,
};
assert.equal(calculateAllowance(1000, 100, fixedOnlyRule), 20);
assert.throws(() => calculateAllowance(1000, 150, {
  ...verifiedUkRule, processing_rate_bps: 7000, fx_rate_bps: 3000,
}), /combined Stripe processing and FX rates must be below 100%/);
assert.throws(() => calculateAllowance(-1, 150, verifiedUkRule), /tip or Playtested fee is invalid/);
assert.throws(() => calculateAllowance(1000, 150, {
  ...verifiedUkRule, enabled: false,
}), /pricing has not been verified/);
assert.throws(() => calculateAllowance(1000, 99, verifiedUkRule),
  /at least £1.00/, "Playtested must not quote below the £1 retained-fee target.");

assert.equal(getCardOrigin("GB", "GB"), "domestic");
assert.equal(getCardOrigin("GB", "FR"), "eea");
assert.equal(getCardOrigin("DE", "FR"), "eea");
assert.equal(getCardOrigin("US", "US"), "domestic");
assert.equal(getCardOrigin("CA", "CA"), "domestic");
assert.equal(getCardOrigin("US", "GB"), "international");
assert.equal(getCardOrigin("CA", "US"), "international");
assert.equal(getCardOrigin("FR", "GB"), "uk",
  "UK-issued cards for EEA payout accounts use their own verified pricing corridor.");
assert.equal(getCardOrigin("GB", "US"), "international",
  "US card estimates use the international pricing corridor.");

const migration = await readFile(new URL(
  "../supabase/migrations/20261213203809_tester_tip_processing_allowance_rules.sql", import.meta.url,
), "utf8");
const db = new PGlite();
await db.exec(`
  CREATE SCHEMA playtested_studios;
  CREATE ROLE anon;
  CREATE ROLE authenticated;
  CREATE ROLE service_role;
`);
await db.exec(migration);
const settlementCurrencyMigration = await readFile(new URL(
  "../supabase/migrations/20261216110000_tester_tip_settlement_currency_allowance_rules.sql", import.meta.url,
), "utf8");
const payoutCurrencies = [
  ["GB","gbp"],["US","usd"],["CA","cad"],
  ["AT","eur"],["BE","eur"],["BG","eur"],["CY","eur"],["DE","eur"],
  ["EE","eur"],["ES","eur"],["FI","eur"],["FR","eur"],["GR","eur"],
  ["HR","eur"],["IE","eur"],["IT","eur"],["LT","eur"],["LU","eur"],
  ["LV","eur"],["MT","eur"],["NL","eur"],["PT","eur"],["SI","eur"],["SK","eur"],
  ["CZ","czk"],["DK","dkk"],["HU","huf"],["LI","chf"],
  ["NO","nok"],["PL","pln"],["RO","ron"],["SE","sek"],
];
for (const [country] of payoutCurrencies) {
  await db.query(
    "INSERT INTO playtested_studios.tester_tip_processing_allowance_rules (payout_country,charge_currency,card_origin,processing_rate_bps,processing_fixed_pence,enabled) VALUES ($1,'gbp','eea',0,0,false)",
    [country],
  );
}
await db.exec(settlementCurrencyMigration);
const mappedCurrencies = await db.query(
  "SELECT payout_country,settlement_currency FROM playtested_studios.tester_tip_processing_allowance_rules ORDER BY payout_country",
);
assert.deepEqual(
  mappedCurrencies.rows.map(row => [row.payout_country,row.settlement_currency]),
  [...payoutCurrencies].sort(([a],[b]) => a.localeCompare(b)),
  "all supported UK, EEA, US and Canadian payout countries must have an explicit settlement currency",
);
await db.query(
  "INSERT INTO playtested_studios.tester_tip_processing_allowance_rules (payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,processing_fixed_pence,enabled) VALUES ('FR','gbp','eur','uk',0,0,false)",
);
const ukBand = await db.query(
  "SELECT count(*)::integer AS count FROM playtested_studios.tester_tip_processing_allowance_rules WHERE payout_country='FR' AND card_origin='uk'",
);
assert.equal(Number(ukBand.rows[0].count),1,"the processing rules schema must accept the dedicated UK card-origin band for EEA payouts");
await db.query(
  "INSERT INTO playtested_studios.tester_tip_processing_allowance_rules (payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,processing_fixed_pence,enabled) VALUES ('GB','gbp','usd','eea',0,0,false)",
);
const separateSettlement = await db.query(
  "SELECT count(*)::integer AS count FROM playtested_studios.tester_tip_processing_allowance_rules WHERE payout_country='GB' AND charge_currency='gbp' AND card_origin='eea'",
);
assert.equal(Number(separateSettlement.rows[0].count),2,
  "the former three-column unique key must be replaced so different settlement currencies can have separate rules");

const empty = await db.query(
  "SELECT count(*)::integer AS count FROM playtested_studios.tester_tip_processing_allowance_rules WHERE enabled",
);
assert.equal(Number(empty.rows[0].count), 0, "No processing rate may be enabled by default.");

await db.query(`
  INSERT INTO playtested_studios.tester_tip_processing_allowance_rules
    (payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,processing_fixed_pence,
     fx_rate_bps,fx_fixed_pence,enabled,verification_reference)
  VALUES ('GB','gbp','gbp','domestic',150,20,0,0,true,'ACCOUNT_VERIFIED:2026-12-16:connected-account pricing checked')
`);
const exact = await db.query(
  "SELECT * FROM public.tester_tip_get_processing_allowance_rule('gb','GBP','GBP','DOMESTIC')",
);
assert.equal(exact.rows.length, 1);
assert.equal(exact.rows[0].enabled, true);
assert.ok(exact.rows[0].id, "The exact matched rule identity must be returned for the checkout ledger snapshot.");
assert.equal(exact.rows[0].settlement_currency, "gbp");
const wrongSettlement = await db.query(
  "SELECT * FROM public.tester_tip_get_processing_allowance_rule('GB','gbp','usd','domestic')",
);
assert.equal(wrongSettlement.rows.length, 0,
  "a processing rule must never be reused across a different Stripe settlement currency");
assert.equal(Number(exact.rows[0].processing_rate_bps), 150);
assert.equal(Number(exact.rows[0].processing_fixed_pence), 20);

const wrongOrigin = await db.query(
  "SELECT * FROM public.tester_tip_get_processing_allowance_rule('GB','gbp','gbp','international')",
);
assert.equal(wrongOrigin.rows.length, 0, "A different card-origin corridor must not inherit another rate.");
const unknownOrigin = await db.query(
  "SELECT * FROM public.tester_tip_get_processing_allowance_rule('GB','gbp','gbp','unknown')",
);
assert.equal(unknownOrigin.rows.length, 0, "Unknown card origin must have its own explicit conservative rule.");

await assert.rejects(
  db.query(`
    INSERT INTO playtested_studios.tester_tip_processing_allowance_rules
      (payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,enabled)
    VALUES ('US','usd','usd','domestic',300,true)
  `),
  /check constraint/i,
  "A rate cannot be enabled without a verification reference.",
);
await assert.rejects(
  db.query(`
    INSERT INTO playtested_studios.tester_tip_processing_allowance_rules
      (payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,
       processing_fixed_pence,fx_rate_bps,fx_fixed_pence,enabled,verification_reference)
    VALUES ('US','usd','usd','domestic',300,20,0,0,true,'just checked')
  `),
  /check constraint/i,
  "an enabled fee rule must have a dated account verification or Stripe support case reference",
);

const privileges = await db.query(`
  SELECT
    has_table_privilege('anon','playtested_studios.tester_tip_processing_allowance_rules','SELECT') AS anon_select,
    has_function_privilege('service_role','public.tester_tip_get_processing_allowance_rule(text,text,text,text)','EXECUTE') AS service_exec,
    has_function_privilege('anon','public.tester_tip_get_processing_allowance_rule(text,text,text,text)','EXECUTE') AS anon_exec
`);
assert.equal(privileges.rows[0].anon_select, false);
assert.equal(privileges.rows[0].service_exec, true);
assert.equal(privileges.rows[0].anon_exec, false);

// Apply the production £1 retained-fee target and fee-evidence columns.
await db.exec(`
  CREATE TABLE playtested_studios.tester_tips (
    id uuid PRIMARY KEY,
    actual_processing_fee_pence integer,
    actual_fx_fee_pence integer,
    processing_fee_platform_absorbed_pence integer NOT NULL DEFAULT 0
  );
`);
const countryPricingMigration = await readFile(new URL(
  "../supabase/migrations/20261214096400_tester_tip_fee_evidence.sql", import.meta.url,
), "utf8");
await db.exec(countryPricingMigration);
const countryRules = await db.query(`
  SELECT count(*)::integer AS count
  FROM playtested_studios.tester_tip_processing_allowance_rules
  WHERE enabled
`);
assert.equal(Number(countryRules.rows[0].count), 1,
  "only the explicit verified UK fixture may be enabled; public list-price estimates must remain disabled.");
const floorColumns = await db.query(`
  SELECT column_name FROM information_schema.columns
  WHERE table_schema='playtested_studios' AND table_name='tester_tips'
    AND column_name IN ('platform_fee_retained_pence','actual_processing_fee_settlement_minor',
      'actual_fx_fee_settlement_minor','fee_settlement_currency','fee_exchange_rate')
  ORDER BY column_name
`);
assert.equal(floorColumns.rows.length, 5,
  "the ledger stores actual settlement-currency costs and the retained platform fee.");

await db.close();
console.log("Tester-tip processing allowance configuration tests passed.");
