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
