import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import * as ts from "typescript";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../lib/tester-tips/settlement-currency.ts", import.meta.url), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
runInNewContext(compiled, { module: loaded, exports: loaded.exports });
const resolve = loaded.exports.resolveTesterTipSettlementCurrency;
const load = loaded.exports.loadTesterTipSettlementCurrency;
const readSnapshot = loaded.exports.readTesterTipSettlementCurrencySnapshot;

assert.deepEqual(
  JSON.parse(JSON.stringify(resolve({
    defaultCurrency: "gbp",
    chargeCurrency: "gbp",
    externalAccounts: { data: [{ object: "bank_account", currency: "gbp" }], has_more: false },
  }))),
  { settlementCurrency: "gbp", currencyConversionRequired: false },
);

assert.deepEqual(
  JSON.parse(JSON.stringify(resolve({
    defaultCurrency: "usd",
    chargeCurrency: "gbp",
    externalAccounts: { data: [{ object: "bank_account", currency: "usd" }], has_more: false },
  }))),
  { settlementCurrency: "usd", currencyConversionRequired: true },
);

assert.deepEqual(
  JSON.parse(JSON.stringify(resolve({
    defaultCurrency: "eur",
    chargeCurrency: "gbp",
    externalAccounts: { data: [{ object: "bank_account", currency: "eur" }], has_more: false },
  }))),
  { settlementCurrency: "eur", currencyConversionRequired: true },
);

assert.throws(
  () => resolve({
    defaultCurrency: "usd",
    chargeCurrency: "gbp",
    externalAccounts: {
      data: [
        { object: "bank_account", currency: "usd" },
        { object: "bank_account", currency: "gbp" },
      ],
      has_more: false,
    },
  }),
  /Multi-currency settlement fees are not yet priced/,
);

assert.throws(
  () => resolve({
    defaultCurrency: "usd",
    chargeCurrency: "gbp",
    externalAccounts: { data: [], has_more: true },
  }),
  /more settlement bank accounts than could be checked/,
);

assert.throws(
  () => resolve({
    defaultCurrency: null,
    chargeCurrency: "gbp",
    externalAccounts: { data: [], has_more: false },
  }),
  /supported account settlement currency/,
);

assert.throws(
  () => resolve({
    defaultCurrency: "usd",
    chargeCurrency: "gbp",
    externalAccounts: {},
  }),
  /settlement bank accounts could not be verified/,
);
assert.throws(
  () => resolve({
    defaultCurrency: "jpy",
    chargeCurrency: "gbp",
    externalAccounts: { data: [], has_more: false },
  }),
  /supported account settlement currency/,
);

const requestedPaths = [];
const loadedCurrency = await load("acct_123", async path => {
  requestedPaths.push(path);
  if (path === "accounts/acct_123") return { default_currency: "cad" };
  if (path === "accounts/acct_123/external_accounts?object=bank_account&limit=100") {
    return { data: [{ object: "bank_account", currency: "cad" }], has_more: false };
  }
  throw new Error("Unexpected Stripe lookup " + path);
}, "cad");
assert.deepEqual(
  JSON.parse(JSON.stringify(loadedCurrency)),
  { settlementCurrency: "cad", currencyConversionRequired: false },
);
assert.equal(requestedPaths.length, 2);

assert.equal(
  readSnapshot([{ rule_order: 1 }, { settlement_currency: "USD" }]),
  "usd",
);
assert.throws(
  () => readSnapshot([{ rule_order: 1 }]),
  /no settlement-currency evidence/,
);
assert.throws(
  () => readSnapshot([{ settlement_currency: "US" }]),
  /invalid settlement currency/,
);

console.log("PASS tester-tip settlement currency: primary account currency is explicit and unpriced multi-currency settlement is blocked.");
