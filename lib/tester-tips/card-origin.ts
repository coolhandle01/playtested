import { EEA_PAYOUT_COUNTRY_CODES } from "@/lib/tester-tips/supported-countries";

const EEA_PAYOUT_COUNTRIES = new Set<string>(EEA_PAYOUT_COUNTRY_CODES);

// These are the only card-origin regions Playtested supports for tester tips.
// France is the internal two-letter representative code for the EEA estimate.
// The checkout label is the region "EEA / Europe"; this value is never shown.
export const EEA_CARD_COUNTRY_ESTIMATE_CODE = "FR" as const;
export const TESTER_TIP_CARD_COUNTRY_ESTIMATES = ["GB",EEA_CARD_COUNTRY_ESTIMATE_CODE,"US","CA"] as const;
export type TesterTipCardCountryEstimate = typeof TESTER_TIP_CARD_COUNTRY_ESTIMATES[number];
export type TesterTipCardOriginPricingGroup = "domestic" | "eea" | "uk" | "international";

/**
 * Selects a conservative pricing band from the payer's stated card region.
 * A UK card estimate reserves against the premium UK card rate so the fee is
 * not underfunded. Stripe's actual card country and fee remain authoritative.
 */
export function getTesterTipCardOriginPricingGroup(
  payoutCountry: string,
  cardCountryEstimate: TesterTipCardCountryEstimate,
): TesterTipCardOriginPricingGroup {
  const payout = payoutCountry.trim().toUpperCase();
  if (!TESTER_TIP_CARD_COUNTRY_ESTIMATES.includes(cardCountryEstimate)) {
    throw new Error("Choose a supported payment card region: UK, EEA, US or Canada.");
  }
  if (cardCountryEstimate === EEA_CARD_COUNTRY_ESTIMATE_CODE) {
    return payout === "GB" || EEA_PAYOUT_COUNTRIES.has(payout) ? "eea" : "international";
  }
  // Stripe's EEA pricing distinguishes cards issued in the UK from other
  // international cards: UK-issued cards use the EEA cross-border card rate,
  // while US/Canadian cards use the international-card rate.
  if (EEA_PAYOUT_COUNTRIES.has(payout) && cardCountryEstimate === "GB") return "uk";
  if (cardCountryEstimate === payout) return "domestic";
  return "international";
}

/**
 * The only available developer-currency signal at tip time is the selected
 * card-issuing region. This controls the amount the developer sees and enters;
 * the actual direct charge remains in the tester's verified local payout
 * currency, with an explicit conversion in the quote.
 */
export function getTesterTipDeveloperCurrencyForCardOrigin(
  cardCountryEstimate: TesterTipCardCountryEstimate,
): "gbp" | "eur" | "usd" | "cad" {
  const currencies: Record<TesterTipCardCountryEstimate, "gbp" | "eur" | "usd" | "cad"> = {
    GB: "gbp",
    FR: "eur",
    US: "usd",
    CA: "cad",
  };
  return currencies[cardCountryEstimate];
}
