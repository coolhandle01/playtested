import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

const source = await readFile(new URL("../lib/tester-tips/developer-currency.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", js)(exports);

const {
  getUnbufferedGbpToCurrencyRate,
  getDeveloperTipAmountBounds,
  convertDeveloperTipToPayoutCurrency,
  convertPayoutTotalToDeveloperCurrency,
} = exports;

const gbp = { currency: "gbp", fxRate: 1, fxBufferBps: 0 };
const usd = { currency: "usd", fxRate: 1.3125, fxBufferBps: 500 };
const cad = { currency: "cad", fxRate: 1.785, fxBufferBps: 500 };

assert.equal(getUnbufferedGbpToCurrencyRate(gbp), 1);
assert.equal(getUnbufferedGbpToCurrencyRate(usd), 1.25);
assert.equal(getUnbufferedGbpToCurrencyRate(cad), 1.7);

// A US developer selects $10.00; the UK tester receives the GBP equivalent.
// The conversion is server-side and rounds up to the next penny.
assert.equal(convertDeveloperTipToPayoutCurrency(
  1000,
  getUnbufferedGbpToCurrencyRate(usd),
  getUnbufferedGbpToCurrencyRate(gbp),
), 800);

// A UK developer selects £10; a Canadian tester receives the CAD equivalent.
assert.equal(convertDeveloperTipToPayoutCurrency(
  1000,
  getUnbufferedGbpToCurrencyRate(gbp),
  getUnbufferedGbpToCurrencyRate(cad),
), 1700);

const usdBounds = getDeveloperTipAmountBounds(getUnbufferedGbpToCurrencyRate(usd));
assert.deepEqual(usdBounds, {
  minimumTipMinor: 625,
  maximumTipMinor: 3750,
  presetTipAmountsMinor: [625, 1250, 1875],
});
assert.equal(convertPayoutTotalToDeveloperCurrency(2246, 1.25, 1), 2808);
assert.throws(() => getUnbufferedGbpToCurrencyRate({ currency: "usd", fxRate: 0, fxBufferBps: 500 }));
assert.throws(() => convertDeveloperTipToPayoutCurrency(1000, 0, 1));
assert.throws(() => getDeveloperTipAmountBounds(Number.NaN));

console.log("Tester-tip developer-currency display and payout conversion tests passed.");
