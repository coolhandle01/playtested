import { getMinimumRetainedMarginQuote } from "@/lib/tester-tips/ecb-fx";
import { formatMinorAmount } from "@/lib/tester-tips/currency.mjs";
import { getUnbufferedGbpToCurrencyRate } from "@/lib/tester-tips/developer-currency";
import {
  DEVELOPER_RECIPROCITY_CARD_CURRENCY,
  calculateCampaignUnlockLocalPrice,
  roundToNearestEnding99,
} from "./pricing.mjs";

export const DEVELOPER_RECIPROCITY_CARD_REGIONS = [
  { code: "GB", label: "United Kingdom", currency: DEVELOPER_RECIPROCITY_CARD_CURRENCY.GB },
  { code: "FR", label: "EEA / Europe", currency: DEVELOPER_RECIPROCITY_CARD_CURRENCY.FR },
  { code: "US", label: "United States", currency: DEVELOPER_RECIPROCITY_CARD_CURRENCY.US },
  { code: "CA", label: "Canada", currency: DEVELOPER_RECIPROCITY_CARD_CURRENCY.CA },
] as const;

export type DeveloperReciprocityCardCountry = typeof DEVELOPER_RECIPROCITY_CARD_REGIONS[number]["code"];

export type DeveloperReciprocityUnlockPrice = {
  cardCountryEstimate: DeveloperReciprocityCardCountry;
  currency: "gbp" | "eur" | "usd" | "cad";
  amountMinor: number;
  formattedAmount: string;
  fxRate: number;
  fxSource: string;
  fxReferenceDate: string | null;
};

/**
 * Base unlock is £6.99. Non-GBP prices use the unbuffered current ECB
 * reference rate, then round to the nearest .99 price point. This is a fixed
 * customer price; the separate 5% tester-tip safety buffer is not applied.
 * We fail closed if the official reference quote is stale or unavailable.
 */
export async function getDeveloperReciprocityUnlockPrice(
  cardCountryEstimate: string,
): Promise<DeveloperReciprocityUnlockPrice> {
  const region = DEVELOPER_RECIPROCITY_CARD_REGIONS.find(
    item => item.code === cardCountryEstimate.trim().toUpperCase(),
  );
  if (!region) throw new Error("Choose where your payment card was issued.");

  if (region.currency === "gbp") {
    return {
      cardCountryEstimate: region.code,
      currency: "gbp",
      amountMinor: 699,
      formattedAmount: formatMinorAmount(699, "gbp"),
      fxRate: 1,
      fxSource: "GBP_FIXED",
      fxReferenceDate: null,
    };
  }

  const quote = await getMinimumRetainedMarginQuote(region.currency);
  const fxRate = getUnbufferedGbpToCurrencyRate({
    currency: quote.currency,
    fxRate: quote.fxRate,
    fxBufferBps: quote.fxBufferBps,
  });
  const amountMinor = calculateCampaignUnlockLocalPrice(699, fxRate);
  return {
    cardCountryEstimate: region.code,
    currency: region.currency,
    amountMinor,
    formattedAmount: formatMinorAmount(amountMinor, region.currency),
    fxRate,
    fxSource: "ECB_EXR_DAILY_REFERENCE",
    fxReferenceDate: quote.fxReferenceDate,
  };
}

export function roundCampaignUnlockToNearest99ForTest(amountMinor: number): number {
  return roundToNearestEnding99(amountMinor);
}
