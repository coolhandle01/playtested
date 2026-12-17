import assert from "node:assert/strict";
import {
  calculateMinimumRetainedMinorUnits,
  convertMinorUnitsCeil,
  formatMinorAmount,
  getTesterTipChargeCurrency,
} from "../lib/tester-tips/currency.mjs";

const fx = rate => ({ rate, source: "approved-test-fixture", verifiedAt: "2026-12-16T08:00:00Z" });

assert.equal(getTesterTipChargeCurrency("GB"), "gbp");
assert.equal(getTesterTipChargeCurrency("us"), "usd");
assert.equal(getTesterTipChargeCurrency("CA"), "cad");
assert.equal(getTesterTipChargeCurrency("FR"), "eur");
assert.equal(getTesterTipChargeCurrency("DE"), "eur");
assert.equal(getTesterTipChargeCurrency("BG"), "eur");
assert.equal(getTesterTipChargeCurrency("DK"), "dkk");
assert.equal(getTesterTipChargeCurrency("NO"), "nok");
assert.equal(getTesterTipChargeCurrency("SE"), "sek");
assert.equal(getTesterTipChargeCurrency("PL"), "pln");
assert.equal(getTesterTipChargeCurrency("CZ"), "czk");
assert.equal(getTesterTipChargeCurrency("HU"), "huf");
assert.equal(getTesterTipChargeCurrency("RO"), "ron");
assert.equal(getTesterTipChargeCurrency("LI"), "chf");
assert.equal(getTesterTipChargeCurrency("CH"), null);
assert.equal(getTesterTipChargeCurrency(""), null);

assert.equal(convertMinorUnitsCeil(100, "gbp", "usd", fx(1.27)), 127);
assert.equal(convertMinorUnitsCeil(100, "gbp", "cad", fx(1.82)), 182);
assert.equal(convertMinorUnitsCeil(100, "gbp", "eur", fx(1.17)), 117);
assert.equal(convertMinorUnitsCeil(100, "gbp", "dkk", fx(8.72)), 872);
assert.equal(convertMinorUnitsCeil(100, "gbp", "nok", fx(13.41)), 1341);
assert.equal(convertMinorUnitsCeil(100, "gbp", "sek", fx(13.25)), 1325);
assert.equal(convertMinorUnitsCeil(100, "gbp", "pln", fx(5.12)), 512);
assert.equal(convertMinorUnitsCeil(100, "gbp", "czk", fx(29.1)), 2910);
assert.equal(convertMinorUnitsCeil(100, "gbp", "huf", fx(460.5)), 46050);
assert.equal(convertMinorUnitsCeil(100, "gbp", "ron", fx(5.85)), 585);
assert.equal(convertMinorUnitsCeil(100, "gbp", "chf", fx(1.12)), 112);
assert.equal(convertMinorUnitsCeil(1, "gbp", "usd", fx(1.001)), 2, "conversion rounds up to protect the minimum");
assert.equal(convertMinorUnitsCeil(100, "gbp", "gbp", null), 100);
assert.throws(() => convertMinorUnitsCeil(100, "gbp", "usd", 1.27), /quote object/);
assert.throws(() => convertMinorUnitsCeil(100, "gbp", "usd", { rate: 1.27 }), /source/);
assert.throws(() => convertMinorUnitsCeil(100, "gbp", "usd", { rate: 1.27, source: "fixture" }), /timestamp/);
assert.throws(() => convertMinorUnitsCeil(100, "gbp", "usd", { rate: 1.27, source: "fixture", verifiedAt: "not-a-date" }), /timestamp/);
assert.throws(() => convertMinorUnitsCeil(100, "gbp", "usd", fx(0)), /positive/);

assert.equal(calculateMinimumRetainedMinorUnits("gbp", null), 100);
assert.equal(calculateMinimumRetainedMinorUnits("usd", fx(1.27)), 127);
assert.equal(calculateMinimumRetainedMinorUnits("cad", fx(1.82)), 182);
assert.equal(calculateMinimumRetainedMinorUnits("eur", fx(1.17)), 117);
assert.equal(calculateMinimumRetainedMinorUnits("dkk", fx(8.72)), 872);
assert.equal(calculateMinimumRetainedMinorUnits("chf", fx(1.12)), 112);
assert.throws(() => calculateMinimumRetainedMinorUnits("usd", null), /quote object/);
assert.throws(() => calculateMinimumRetainedMinorUnits("xxx", fx(0.85)), /Unsupported/);
assert.equal(formatMinorAmount(1150, "GBP"), "£11.50");
assert.equal(formatMinorAmount(1150, "USD", "en-US"), "$11.50");
assert.equal(formatMinorAmount(100, "DKK", "da-DK").length > 0, true);
assert.throws(() => formatMinorAmount(100, "XXX"), /Unsupported/);

console.log("Tester-tip local-currency foundation tests passed.");
