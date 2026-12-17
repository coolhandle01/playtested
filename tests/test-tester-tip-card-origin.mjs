import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const supportedSource = await readFile(new URL("../lib/tester-tips/supported-countries.ts", import.meta.url), "utf8");
const supportedJs = ts.transpileModule(supportedSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const supportedExports = {};
new Function("exports", supportedJs)(supportedExports);

const cardOriginSource = await readFile(new URL("../lib/tester-tips/card-origin.ts", import.meta.url), "utf8");
const cardOriginJs = ts.transpileModule(cardOriginSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const cardOriginExports = {};
new Function("exports", "require", cardOriginJs)(cardOriginExports, name => {
  if (name === "@/lib/tester-tips/supported-countries") return supportedExports;
  throw new Error("Unexpected import " + name);
});

const { getTesterTipCardOriginPricingGroup, getTesterTipDeveloperCurrencyForCardOrigin, TESTER_TIP_CARD_COUNTRY_ESTIMATES } = cardOriginExports;
assert.deepEqual(TESTER_TIP_CARD_COUNTRY_ESTIMATES, ["GB", "FR", "US", "CA"]);
assert.equal(getTesterTipDeveloperCurrencyForCardOrigin("GB"), "gbp");
assert.equal(getTesterTipDeveloperCurrencyForCardOrigin("FR"), "eur");
assert.equal(getTesterTipDeveloperCurrencyForCardOrigin("US"), "usd");
assert.equal(getTesterTipDeveloperCurrencyForCardOrigin("CA"), "cad");
assert.equal(getTesterTipCardOriginPricingGroup("GB", "GB"), "domestic");
assert.equal(getTesterTipCardOriginPricingGroup("GB", "FR"), "eea",
  "EEA-issued card estimates use the EEA band for UK payout accounts");
assert.equal(getTesterTipCardOriginPricingGroup("FR", "FR"), "eea");
assert.equal(getTesterTipCardOriginPricingGroup("FR", "GB"), "uk",
  "UK-issued cards use their own band for EEA payout accounts");
assert.equal(getTesterTipCardOriginPricingGroup("US", "US"), "domestic");
assert.equal(getTesterTipCardOriginPricingGroup("CA", "CA"), "domestic");
assert.equal(getTesterTipCardOriginPricingGroup("US", "GB"), "international");
assert.equal(getTesterTipCardOriginPricingGroup("GB", "US"), "international");
assert.equal(getTesterTipCardOriginPricingGroup("GB", "CA"), "international");
assert.throws(() => getTesterTipCardOriginPricingGroup("FR", "DE"), /supported payment card region/);

console.log("Tester-tip supported card-origin pricing group tests passed.");
