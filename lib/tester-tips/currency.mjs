export const TESTER_TIP_CURRENCY_BY_PAYOUT_COUNTRY = Object.freeze({
  GB: "gbp",
  US: "usd",
  CA: "cad",
  AT: "eur", BE: "eur", BG: "eur", CY: "eur", DE: "eur", EE: "eur",
  ES: "eur", FI: "eur", FR: "eur", GR: "eur", HR: "eur", IE: "eur",
  IT: "eur", LT: "eur", LU: "eur", LV: "eur", MT: "eur", NL: "eur",
  PT: "eur", SI: "eur", SK: "eur",
  CZ: "czk", DK: "dkk", HU: "huf", LI: "chf",
  NO: "nok", PL: "pln", RO: "ron", SE: "sek",
});

const SUPPORTED_CURRENCIES = new Set([
  "gbp", "eur", "usd", "cad", "czk", "dkk", "huf", "chf",
  "nok", "pln", "ron", "sek",
]);

export function getTesterTipChargeCurrency(payoutCountry) {
  const country = typeof payoutCountry === "string" ? payoutCountry.trim().toUpperCase() : "";
  return Object.hasOwn(TESTER_TIP_CURRENCY_BY_PAYOUT_COUNTRY, country)
    ? TESTER_TIP_CURRENCY_BY_PAYOUT_COUNTRY[country]
    : null;
}

function decimalRational(value) {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error("A verified positive Stripe exchange rate is required.");
  }
  const match = value.toString().toLowerCase().match(/^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/);
  if (!match) throw new Error("Invalid exchange rate.");
  const fraction = match[2] ?? "";
  const exponent = Number(match[3] ?? 0);
  const scale = fraction.length - exponent;
  if (!Number.isSafeInteger(scale) || Math.abs(scale) > 100) throw new Error("Unsupported exchange-rate precision.");
  let numerator = BigInt(match[1] + fraction);
  let denominator = 1n;
  if (scale > 0) denominator = 10n ** BigInt(scale);
  if (scale < 0) numerator *= 10n ** BigInt(-scale);
  return { numerator, denominator };
}

function verifiedRate(quote) {
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) {
    throw new Error("A verified FX quote object is required.");
  }
  if (typeof quote.source !== "string" || !quote.source.trim()) {
    throw new Error("FX quote source is required.");
  }
  if (typeof quote.verifiedAt !== "string" || !Number.isFinite(Date.parse(quote.verifiedAt))) {
    throw new Error("FX quote verification timestamp is required.");
  }
  return decimalRational(quote.rate);
}

/**
 * Convert minor units using a verified quote expressed as destination major
 * currency per source major currency. All supported currencies have two
 * minor-unit decimal places. The application must select/allowlist the FX
 * source; caller-supplied source metadata is not proof of authenticity.
 */
export function convertMinorUnitsCeil(amountMinor, sourceCurrency, destinationCurrency, quote) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new Error("Invalid minor-unit amount.");
  const source = String(sourceCurrency).toLowerCase();
  const destination = String(destinationCurrency).toLowerCase();
  if (source === destination) return amountMinor;
  if (!SUPPORTED_CURRENCIES.has(source) || !SUPPORTED_CURRENCIES.has(destination)) {
    throw new Error("Unsupported currency conversion.");
  }
  const { numerator, denominator } = verifiedRate(quote);
  const result = (BigInt(amountMinor) * numerator + denominator - 1n) / denominator;
  const converted = Number(result);
  if (!Number.isSafeInteger(converted)) throw new Error("Converted amount is out of range.");
  return converted;
}

/**
 * Convert the hard GBP 1.00 minimum retained platform margin into the
 * connected account's local currency. Non-GBP rates must be supplied as
 * timestamped quote objects from an application-approved FX source.
 */
export function calculateMinimumRetainedMinorUnits(currency, fxQuote) {
  const normalized = String(currency).toLowerCase();
  if (!SUPPORTED_CURRENCIES.has(normalized)) {
    throw new Error("Unsupported tester-tip currency.");
  }
  if (normalized === "gbp") return 100;
  return convertMinorUnitsCeil(100, "gbp", normalized, fxQuote);
}

export function formatMinorAmount(amountMinor, currency, locale = "en-GB") {
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) throw new Error("Invalid minor-unit amount.");
  const normalized = String(currency).toUpperCase();
  if (!SUPPORTED_CURRENCIES.has(normalized.toLowerCase())) throw new Error("Unsupported tester-tip currency.");
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency: normalized,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amountMinor / 100);
}
