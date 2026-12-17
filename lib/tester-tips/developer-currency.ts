export type TipMarginFxQuote = {
  currency: string;
  fxRate: number;
  fxBufferBps?: number;
};

/** Return the unbuffered ECB reference rate in destination units per GBP. */
export function getUnbufferedGbpToCurrencyRate(quote: TipMarginFxQuote): number {
  const currency = quote.currency.trim().toLowerCase();
  const bufferBps = Number.isSafeInteger(quote.fxBufferBps) ? Number(quote.fxBufferBps) : 0;
  const rate = currency === "gbp" ? 1 : quote.fxRate / (1 + bufferBps / 10_000);
  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error("A verified FX rate is required to display the developer's tip amount.");
  }
  return rate;
}

/** Amount choices preserve the £5–£30 policy bounds, but display in the developer's card currency. */
export function getDeveloperTipAmountBounds(developerRate: number) {
  if (!Number.isFinite(developerRate) || developerRate <= 0) {
    throw new Error("The developer tip currency could not be verified.");
  }
  const minimumTipMinor = Math.ceil(500 * developerRate);
  const maximumTipMinor = Math.floor(3000 * developerRate);
  return {
    minimumTipMinor,
    maximumTipMinor,
    presetTipAmountsMinor: [500, 1000, 1500].map((gbpMinor) => Math.max(
      minimumTipMinor,
      Math.min(maximumTipMinor, Math.round(gbpMinor * developerRate)),
    )),
  };
}

/**
 * Convert the developer-entered amount into the tester's charge currency.
 * Ceiling to the nearest minor unit ensures rounding never reduces the
 * tester's reward below the ECB-converted developer amount.
 */
export function convertDeveloperTipToPayoutCurrency(
  developerAmountMinor: number,
  developerRate: number,
  payoutRate: number,
): number {
  if (!Number.isSafeInteger(developerAmountMinor) || developerAmountMinor <= 0 ||
      !Number.isFinite(developerRate) || developerRate <= 0 ||
      !Number.isFinite(payoutRate) || payoutRate <= 0) {
    throw new Error("The developer tip amount could not be converted safely.");
  }
  const converted = Math.ceil(developerAmountMinor * payoutRate / developerRate);
  if (!Number.isSafeInteger(converted) || converted <= 0) {
    throw new Error("The converted tester reward is outside the supported range.");
  }
  return converted;
}

/** Estimate the total in the developer's display currency; checkout still charges the payout currency. */
export function convertPayoutTotalToDeveloperCurrency(
  payoutAmountMinor: number,
  developerRate: number,
  payoutRate: number,
): number {
  if (!Number.isSafeInteger(payoutAmountMinor) || payoutAmountMinor < 0 ||
      !Number.isFinite(developerRate) || developerRate <= 0 ||
      !Number.isFinite(payoutRate) || payoutRate <= 0) {
    throw new Error("The developer-currency total could not be estimated safely.");
  }
  const converted = Math.ceil(payoutAmountMinor * developerRate / payoutRate);
  if (!Number.isSafeInteger(converted)) {
    throw new Error("The developer-currency total is outside the supported range.");
  }
  return converted;
}
