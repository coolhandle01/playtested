import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../lib/tester-tips/ecb-fx.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = {};
new Function("exports", "require", js)(loaded, name => {
  if (name === "./currency.mjs") return {
    calculateMinimumRetainedMinorUnits: (currency, quote) => Math.ceil(100 * quote.rate),
  };
  throw new Error("Unexpected import " + name);
});

const csv = [
  "KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE",
  "EXR.D.GBP.EUR.SP00.A,D,GBP,EUR,SP00,A,2026-12-15,0.875",
  "EXR.D.USD.EUR.SP00.A,D,USD,EUR,SP00,A,2026-12-15,1.17",
  "EXR.D.CAD.EUR.SP00.A,D,CAD,EUR,SP00,A,2026-12-15,1.61",
  "EXR.D.CZK.EUR.SP00.A,D,CZK,EUR,SP00,A,2026-12-15,24.5",
  "EXR.D.DKK.EUR.SP00.A,D,DKK,EUR,SP00,A,2026-12-15,7.46",
  "EXR.D.HUF.EUR.SP00.A,D,HUF,EUR,SP00,A,2026-12-15,380",
  "EXR.D.CHF.EUR.SP00.A,D,CHF,EUR,SP00,A,2026-12-15,0.94",
  "EXR.D.NOK.EUR.SP00.A,D,NOK,EUR,SP00,A,2026-12-15,11.8",
  "EXR.D.PLN.EUR.SP00.A,D,PLN,EUR,SP00,A,2026-12-15,4.3",
  "EXR.D.RON.EUR.SP00.A,D,RON,EUR,SP00,A,2026-12-15,4.97",
  "EXR.D.SEK.EUR.SP00.A,D,SEK,EUR,SP00,A,2026-12-15,11.2",
].join("\n");


const bundledCad = loaded.getBundledEcbTesterTipMinimumMarginQuote("cad", {
  now: new Date("2026-12-17T14:00:00.000Z"),
});
assert.equal(bundledCad.fxReferenceDate, "2026-12-16");
assert.equal(bundledCad.fxSource, "ECB_EXR_DAILY_REFERENCE_BUNDLED_FALLBACK_2026-12-16_PLUS_500BPS");
assert.equal(bundledCad.fxBufferBps, 500);
assert.equal(bundledCad.fxRate, Number(((1.5461 / 0.83885) * 1.05).toFixed(10)));
assert.equal(bundledCad.minimumRetainedMinor, Math.ceil(100 * bundledCad.fxRate));
const bundledUsd = loaded.getBundledEcbTesterTipMinimumMarginQuote("usd", {
  now: new Date("2026-12-17T14:00:00.000Z"),
});
assert.equal(bundledUsd.fxRate, Number(((1.0704 / 0.83885) * 1.05).toFixed(10)));
const bundledEur = loaded.getBundledEcbTesterTipMinimumMarginQuote("eur", {
  now: new Date("2026-12-17T14:00:00.000Z"),
});
assert.equal(bundledEur.fxRate, Number(((1 / 0.83885) * 1.05).toFixed(10)));
assert.throws(() => loaded.getBundledEcbTesterTipMinimumMarginQuote("cad", {
  now: new Date("2026-12-21T14:00:00.000Z"),
}), /four-day freshness window/);

const parsed = loaded.parseEcbDailyReferenceCsv(csv);
assert.equal(parsed.length, 11);
assert.equal(parsed.find(x => x.currency === "gbp")?.value, 0.875);

const fetchImpl = async url => {
  assert.match(String(url), /^https:\/\/data-api\.ecb\.europa\.eu\/service\/data\/EXR\//);
  return { ok: true, text: async () => csv };
};
const quotes = await loaded.fetchEcbTesterTipMinimumMarginQuotes({
  fetchImpl, now: new Date("2026-12-16T10:00:00.000Z"),
});
assert.equal(quotes.usd.source, "ECB_EXR_DAILY_REFERENCE_PLUS_500BPS");
assert.equal(quotes.usd.referenceDate, "2026-12-15");
assert.equal(quotes.usd.bufferBps, 500);
assert.ok(quotes.usd.rate > 1.17 / 0.875);
assert.ok(quotes.cad.rate > 1.61 / 0.875);
assert.ok(quotes.eur.rate > 1 / 0.875);
assert.ok(quotes.dkk.rate > 7.46 / 0.875);
assert.ok(quotes.nok.rate > 11.8 / 0.875);
assert.ok(quotes.sek.rate > 11.2 / 0.875);
assert.ok(quotes.pln.rate > 4.3 / 0.875);
assert.ok(quotes.czk.rate > 24.5 / 0.875);
assert.ok(quotes.huf.rate > 380 / 0.875);
assert.ok(quotes.ron.rate > 4.97 / 0.875);
assert.ok(quotes.chf.rate > 0.94 / 0.875);
assert.ok(await loaded.getMinimumRetainedMinorForCurrency("usd", {
  fetchImpl, now: new Date("2026-12-16T10:00:00.000Z"),
}) >= 100);

await assert.rejects(() => loaded.fetchEcbTesterTipMinimumMarginQuotes({
  fetchImpl: async () => ({ ok: false, text: async () => "" }),
  now: new Date("2026-12-16T10:00:00.000Z"),
}), /unavailable/);
await assert.rejects(() => loaded.fetchEcbTesterTipMinimumMarginQuotes({
  fetchImpl: async () => ({ ok: true, text: async () => csv.replaceAll("2026-12-15", "2026-12-01") }),
  now: new Date("2026-12-16T10:00:00.000Z"),
}), /stale/);
await assert.rejects(() => loaded.fetchEcbTesterTipMinimumMarginQuotes({
  fetchImpl: async () => ({ ok: true, text: async () => csv.split("\n").filter(line => !line.includes(",CAD,EUR,SP00,A,")).join("\n") }),
  now: new Date("2026-12-16T10:00:00.000Z"),
}), /complete/);
await assert.rejects(() => loaded.getMinimumRetainedMinorForCurrency("xyz", { fetchImpl }), /Unsupported/);

console.log("PASS ECB FX source: fixed ECB endpoint, cross-rate calculation, 5% safety buffer, freshness and fail-closed handling.");
