import { calculateMinimumRetainedMinorUnits } from "./currency.mjs";

const ECB_CSV_URL =
  "https://data-api.ecb.europa.eu/service/data/EXR/D.GBP+USD+CAD+CZK+DKK+HUF+CHF+NOK+PLN+RON+SEK.EUR.SP00.A?lastNObservations=5&format=csvdata";
const SUPPORTED = new Set([
  "gbp", "usd", "cad", "eur", "czk", "dkk", "huf", "chf",
  "nok", "pln", "ron", "sek",
]);
const NON_GBP_CURRENCIES = [
  "usd", "cad", "eur", "czk", "dkk", "huf", "chf",
  "nok", "pln", "ron", "sek",
];

// Last-resort reference snapshot for the admin-only, quote-only regional
// simulator. Values are the ECB's 16 Dec 2026 euro reference rates.
// It is date-bounded by MAX_AGE_MS and never used to authorise or price checkout.
const BUNDLED_ECB_REFERENCE_DATE = "2026-12-16";
const BUNDLED_ECB_UNITS_PER_EUR: Readonly<Record<string, number>> = Object.freeze({
  gbp: 0.83885,
  usd: 1.0704,
  cad: 1.5461,
  czk: 24.519,
  dkk: 7.4758,
  huf: 367.48,
  chf: 0.9326,
  nok: 10.8365,
  pln: 4.4683,
  ron: 5.3471,
  sek: 11.3685,
});
const BUNDLED_ECB_SOURCE = "ECB_EXR_DAILY_REFERENCE_BUNDLED_FALLBACK_2026-12-16_PLUS_500BPS";
const MAX_AGE_MS = 4 * 24 * 60 * 60 * 1000;
const SAFETY_BUFFER_BPS = 500;
// The ECB reference rate is daily, so retain a shared server-process copy for
// six hours and coalesce concurrent region-preview requests. The browser must
// not trigger a slow ECB round trip every time a payout region is changed.
const ECB_QUOTES_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
type EcbQuotes = Record<string, { rate: number; source: string; verifiedAt: string; referenceDate: string; bufferBps: number }>;
let cachedEcbQuotes: { quotes: EcbQuotes; cachedAt: number } | null = null;
let ecbQuotesFetchInFlight: Promise<EcbQuotes> | null = null;

type Observation = { currency: string; date: string; value: number };

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"' && quoted && line[i + 1] === '"') {
      cell += '"'; i += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(cell); cell = "";
    } else {
      cell += char;
    }
  }
  cells.push(cell);
  return cells;
}

export function parseEcbDailyReferenceCsv(csv: string): Observation[] {
  const lines = csv.trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error("ECB FX response contained no observations.");
  const headers = parseCsvLine(lines[0]).map(value => value.trim().toUpperCase());
  const currencyIndex = headers.indexOf("CURRENCY");
  const dateIndex = headers.indexOf("TIME_PERIOD");
  const valueIndex = headers.indexOf("OBS_VALUE");
  const denominatorIndex = headers.indexOf("CURRENCY_DENOM");
  const frequencyIndex = headers.indexOf("FREQ");
  const typeIndex = headers.indexOf("EXR_TYPE");
  const suffixIndex = headers.indexOf("EXR_SUFFIX");
  if ([currencyIndex, dateIndex, valueIndex, denominatorIndex, frequencyIndex, typeIndex, suffixIndex].some(i => i < 0)) {
    throw new Error("ECB FX response schema was not recognised.");
  }
  const observations: Observation[] = [];
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cells = parseCsvLine(line);
    const currency = cells[currencyIndex]?.toLowerCase();
    const date = cells[dateIndex];
    const value = Number(cells[valueIndex]);
    if (typeof currency !== "string" || typeof date !== "string" ||
        cells[frequencyIndex] !== "D" || cells[denominatorIndex] !== "EUR" ||
        cells[typeIndex] !== "SP00" || cells[suffixIndex] !== "A" ||
        !SUPPORTED.has(currency) || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
        !Number.isFinite(value) || value <= 0) continue;
    observations.push({ currency, date, value });
  }
  return observations;
}

/**
 * Fetches ECB daily reference rates from a fixed, application-controlled URL.
 * Returns GBP->local-currency quotes padded by 5% for conservative minimum-
 * margin quoting. This is a reference-rate safety buffer, not a guarantee of
 * Stripe's eventual conversion rate or fee. Non-GBP reconciliation remains
 * manual until actual Stripe settlement and refund legs are verified.
 */
export async function fetchEcbTesterTipMinimumMarginQuotes(options: {
  fetchImpl?: typeof fetch;
  now?: Date;
} = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? new Date();
  // Tests that inject a clock or fetch implementation remain fully isolated.
  const useSharedCache = !options.fetchImpl && !options.now;
  if (useSharedCache && cachedEcbQuotes &&
      Date.now() - cachedEcbQuotes.cachedAt < ECB_QUOTES_CACHE_TTL_MS) {
    return cachedEcbQuotes.quotes;
  }
  if (useSharedCache && ecbQuotesFetchInFlight) return ecbQuotesFetchInFlight;

  const loadQuotes = async (): Promise<EcbQuotes> => {
  const response = await fetchImpl(ECB_CSV_URL, {
    headers: { Accept: "text/csv" },
    // Render occasionally takes longer than five seconds to reach ECB. Keep a
    // bounded timeout, but do not turn a brief upstream delay into a failed UI.
    signal: AbortSignal.timeout(15000),
    cache: "no-store",
  });
  if (!response.ok) throw new Error("ECB FX reference service is unavailable.");
  const observations = parseEcbDailyReferenceCsv(await response.text());
  const byDate = new Map<string, Map<string, number>>();
  for (const item of observations) {
    const values = byDate.get(item.date) ?? new Map<string, number>();
    values.set(item.currency, item.value);
    byDate.set(item.date, values);
  }
  const common = [...byDate.entries()]
    .filter(([, values]) => ["gbp", "usd", "cad", "czk", "dkk", "huf", "chf", "nok", "pln", "ron", "sek"].every(currency => values.has(currency)))
    .sort(([a], [b]) => b.localeCompare(a))[0];
  if (!common) throw new Error("ECB did not return a complete reference-rate set for all supported payout currencies.");
  const [referenceDate, values] = common;
  const referenceTime = Date.parse(referenceDate + "T00:00:00Z");
  if (!Number.isFinite(referenceTime) || referenceTime > now.getTime() + 24 * 60 * 60 * 1000 ||
      now.getTime() - referenceTime > MAX_AGE_MS) {
    throw new Error("ECB FX reference rates are stale; local-currency checkout is blocked.");
  }
  const gbpPerEur = values.get("gbp");
  if (!gbpPerEur || gbpPerEur <= 0) throw new Error("ECB GBP reference rate is invalid.");
  const quotes = {} as EcbQuotes;
  for (const currency of NON_GBP_CURRENCIES) {
    const destinationPerEur = currency === "eur" ? 1 : values.get(currency);
    if (!destinationPerEur || destinationPerEur <= 0) throw new Error("ECB " + currency.toUpperCase() + " reference rate is invalid.");
    const rawRate = destinationPerEur / gbpPerEur;
    const bufferedRate = rawRate * (1 + SAFETY_BUFFER_BPS / 10_000);
    if (!Number.isFinite(bufferedRate) || bufferedRate <= 0) throw new Error("ECB conversion rate calculation failed.");
    quotes[currency] = {
      rate: Number(bufferedRate.toFixed(10)),
      source: "ECB_EXR_DAILY_REFERENCE_PLUS_500BPS",
      verifiedAt: now.toISOString(),
      referenceDate,
      bufferBps: SAFETY_BUFFER_BPS,
    };
  }
  return quotes;
  };

  if (!useSharedCache) return loadQuotes();
  const pendingFetch = loadQuotes();
  ecbQuotesFetchInFlight = pendingFetch;
  try {
    const quotes = await pendingFetch;
    cachedEcbQuotes = { quotes, cachedAt: Date.now() };
    return quotes;
  } catch (error) {
    // A previously verified ECB daily quote may be reused during a temporary
    // outage only while its published observation remains inside MAX_AGE_MS.
    const cachedReferenceDate = Object.values(cachedEcbQuotes?.quotes ?? {})[0]?.referenceDate;
    const cachedReferenceTime = cachedReferenceDate
      ? Date.parse(cachedReferenceDate + "T00:00:00Z")
      : Number.NaN;
    if (cachedEcbQuotes && Number.isFinite(cachedReferenceTime) &&
        Date.now() - cachedReferenceTime <= MAX_AGE_MS &&
        cachedReferenceTime <= Date.now() + 24 * 60 * 60 * 1000) {
      return cachedEcbQuotes.quotes;
    }
    throw error;
  } finally {
    if (ecbQuotesFetchInFlight === pendingFetch) ecbQuotesFetchInFlight = null;
  }
}

/**
 * Dated ECB fallback used only by the authenticated, quote-only admin
 * simulator. The live pricing endpoint remains preferred whenever a valid
 * in-process rate set exists. A background refresh seeds the process cache
 * for subsequent requests, but this request does not wait for ECB.
 */
export function getBundledEcbTesterTipMinimumMarginQuote(
  currency: string,
  options: { now?: Date } = {},
) {
  const normalized = currency.trim().toLowerCase();
  if (!SUPPORTED.has(normalized)) throw new Error("Unsupported tester-tip currency.");
  if (normalized === "gbp") {
    return {
      currency: "gbp", minimumRetainedMinor: 100, fxRate: 1,
      fxSource: "GBP_FIXED", fxReferenceDate: null,
      fxVerifiedAt: null, fxBufferBps: 0,
    };
  }
  const now = options.now ?? new Date();
  const referenceTime = Date.parse(BUNDLED_ECB_REFERENCE_DATE + "T00:00:00.000Z");
  if (!Number.isFinite(referenceTime) || referenceTime > now.getTime() + 24 * 60 * 60 * 1000 ||
      now.getTime() - referenceTime > MAX_AGE_MS) {
    throw new Error("The bundled ECB fallback is outside the four-day freshness window.");
  }
  const gbpPerEur = BUNDLED_ECB_UNITS_PER_EUR.gbp;
  const destinationPerEur = normalized === "eur" ? 1 : BUNDLED_ECB_UNITS_PER_EUR[normalized];
  if (!destinationPerEur || !gbpPerEur) {
    throw new Error("No bundled ECB reference rate exists for " + normalized.toUpperCase() + ".");
  }
  const rate = Number(((destinationPerEur / gbpPerEur) * (1 + SAFETY_BUFFER_BPS / 10_000)).toFixed(10));
  const quote = {
    rate,
    source: BUNDLED_ECB_SOURCE,
    verifiedAt: BUNDLED_ECB_REFERENCE_DATE + "T00:00:00.000Z",
    referenceDate: BUNDLED_ECB_REFERENCE_DATE,
    bufferBps: SAFETY_BUFFER_BPS,
  };
  return {
    currency: normalized,
    minimumRetainedMinor: calculateMinimumRetainedMinorUnits(normalized, quote),
    fxRate: quote.rate,
    fxSource: quote.source,
    fxReferenceDate: quote.referenceDate,
    fxVerifiedAt: quote.verifiedAt,
    fxBufferBps: quote.bufferBps,
  };
}

/**
 * Fast path for admin regional fee previews. Use a fresh in-process ECB quote
 * when available; otherwise return the date-bounded official snapshot
 * immediately and refresh the shared cache without blocking the preview.
 */
export async function getAdminPreviewMinimumRetainedMarginQuote(currency: string) {
  const normalized = currency.trim().toLowerCase();
  if (!SUPPORTED.has(normalized)) throw new Error("Unsupported tester-tip currency.");
  if (normalized === "gbp") return getBundledEcbTesterTipMinimumMarginQuote("gbp");

  const now = new Date();
  const cachedQuote = cachedEcbQuotes?.quotes[normalized];
  const cachedReferenceTime = cachedQuote?.referenceDate
    ? Date.parse(cachedQuote.referenceDate + "T00:00:00.000Z")
    : Number.NaN;
  if (cachedQuote && Number.isFinite(cachedReferenceTime) &&
      cachedReferenceTime <= now.getTime() + 24 * 60 * 60 * 1000 &&
      now.getTime() - cachedReferenceTime <= MAX_AGE_MS) {
    if (!cachedEcbQuotes || now.getTime() - cachedEcbQuotes.cachedAt >= ECB_QUOTES_CACHE_TTL_MS) {
      void fetchEcbTesterTipMinimumMarginQuotes().catch(() => undefined);
    }
    return {
      currency: normalized,
      minimumRetainedMinor: calculateMinimumRetainedMinorUnits(normalized, cachedQuote),
      fxRate: cachedQuote.rate,
      fxSource: cachedQuote.source,
      fxReferenceDate: cachedQuote.referenceDate,
      fxVerifiedAt: cachedQuote.verifiedAt,
      fxBufferBps: cachedQuote.bufferBps,
    };
  }

  // The fallback is allowed only for this explicitly admin-authorised,
  // quote-only call. Standard quotes and every checkout still require a live
  // ECB quote through getMinimumRetainedMarginQuote().
  const fallback = getBundledEcbTesterTipMinimumMarginQuote(normalized, { now });
  if (!ecbQuotesFetchInFlight) {
    void fetchEcbTesterTipMinimumMarginQuotes().catch(() => undefined);
  }
  return fallback;
}

export async function getMinimumRetainedMarginQuote(currency: string, options: {
  fetchImpl?: typeof fetch;
  now?: Date;
} = {}) {
  const normalized = currency.toLowerCase();
  if (!SUPPORTED.has(normalized)) throw new Error("Unsupported tester-tip currency.");
  if (normalized === "gbp") {
    return {
      currency: "gbp", minimumRetainedMinor: 100, fxRate: 1,
      fxSource: "GBP_FIXED", fxReferenceDate: null,
      fxVerifiedAt: null, fxBufferBps: 0,
    };
  }
  const quotes = await fetchEcbTesterTipMinimumMarginQuotes(options);
  const quote = quotes[normalized];
  if (!quote) throw new Error("No approved ECB FX quote exists for " + normalized.toUpperCase() + ".");
  return {
    currency: normalized,
    minimumRetainedMinor: calculateMinimumRetainedMinorUnits(normalized, quote),
    fxRate: quote.rate,
    fxSource: quote.source,
    fxReferenceDate: quote.referenceDate,
    fxVerifiedAt: quote.verifiedAt,
    fxBufferBps: quote.bufferBps,
  };
}

export async function getMinimumRetainedMinorForCurrency(currency: string, options: {
  fetchImpl?: typeof fetch;
  now?: Date;
} = {}): Promise<number> {
  return (await getMinimumRetainedMarginQuote(currency, options)).minimumRetainedMinor;
}
