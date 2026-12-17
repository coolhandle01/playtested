/**
 * Indicative public Stripe card-pricing benchmarks for Playtested's four
 * supported tester payout regions. These are deliberately disabled preview
 * rules, never production fee configuration.
 *
 * Stripe's published country pricing is not an account-specific Connect quote.
 * We assume the charge and connected-account settlement currencies match.
 */
const REGION_PRICING = Object.freeze({
  GB: {
    currency: "gbp",
    fixedMinor: 20,
    rates: { domestic: 280, eea: 250, international: 315 },
    sourceUrl: "https://stripe.com/gb/payments/pricing",
    sourceLabel: "UK published online card pricing",
  },
  FR: {
    currency: "eur",
    fixedMinor: 25,
    rates: { domestic: 280, eea: 280, uk: 250, international: 315 },
    sourceUrl: "https://stripe.com/en-fr/payments/pricing",
    sourceLabel: "EEA published online card pricing (France / EUR representative)",
  },
  US: {
    currency: "usd",
    fixedMinor: 30,
    rates: { domestic: 290, international: 440 },
    sourceUrl: "https://stripe.com/us/pricing",
    sourceLabel: "US published online card pricing",
  },
  CA: {
    currency: "cad",
    fixedMinor: 30,
    rates: { domestic: 290, international: 370 },
    sourceUrl: "https://stripe.com/en-ca/payments/pricing",
    sourceLabel: "Canada published online card pricing",
  },
});

/**
 * Build a disabled, quote-only processing rule for a representative region.
 * @param {string} payoutCountry One of GB, FR (EEA/EUR representative), US, CA.
 * @param {string} chargeCurrency Local charge currency.
 * @param {string} settlementCurrency Assumed connected-account settlement currency.
 * @param {string} cardOrigin Card-origin pricing group.
 * @returns {null | {
 *  payout_country:string, charge_currency:string, settlement_currency:string,
 *  card_origin:string, processing_rate_bps:number, processing_fixed_pence:number,
 *  fx_rate_bps:number, fx_fixed_pence:number, enabled:false,
 *  verification_reference:null, public_pricing_source_url:string,
 *  public_pricing_label:string
 * }}
 */
export function getPublicRegionSelfTestProcessingPreviewRule(
  payoutCountry,
  chargeCurrency,
  settlementCurrency,
  cardOrigin,
) {
  const country = String(payoutCountry ?? "").trim().toUpperCase();
  const currency = String(chargeCurrency ?? "").trim().toLowerCase();
  const settlement = String(settlementCurrency ?? "").trim().toLowerCase();
  const region = REGION_PRICING[country];
  if (!region || currency !== region.currency || settlement !== region.currency) return null;
  const rate = region.rates[String(cardOrigin ?? "").trim().toLowerCase()];
  if (!Number.isSafeInteger(rate)) return null;

  return {
    payout_country: country,
    charge_currency: currency,
    settlement_currency: settlement,
    card_origin: String(cardOrigin).trim().toLowerCase(),
    processing_rate_bps: rate,
    processing_fixed_pence: region.fixedMinor,
    // No Stripe FX fee is assumed where charge and connected-account
    // settlement currencies match. Platform-level FX/payout costs are excluded.
    fx_rate_bps: 0,
    fx_fixed_pence: 0,
    enabled: false,
    verification_reference: null,
    public_pricing_source_url: region.sourceUrl,
    public_pricing_label: region.sourceLabel,
  };
}

/**
 * Calculate the estimated processing amounts Stripe would deduct from the
 * complete Checkout amount (including the separate allowance line item).
 */
export function estimatePublicRegionStripeFees(grossChargeMinor, rule) {
  if (!Number.isSafeInteger(grossChargeMinor) || grossChargeMinor <= 0) {
    throw new Error("A positive safe-integer Checkout amount is required.");
  }
  for (const key of ["processing_rate_bps", "processing_fixed_pence", "fx_rate_bps", "fx_fixed_pence"]) {
    if (!Number.isSafeInteger(rule?.[key]) || rule[key] < 0) {
      throw new Error("The preview Stripe fee rule is invalid.");
    }
  }
  return {
    processingFeeMinor: Math.ceil(grossChargeMinor * rule.processing_rate_bps / 10000) +
      rule.processing_fixed_pence,
    fxFeeMinor: Math.ceil(grossChargeMinor * rule.fx_rate_bps / 10000) +
      rule.fx_fixed_pence,
  };
}

export const PUBLIC_REGION_PREVIEW_COUNTRIES = Object.freeze(["GB", "FR", "US", "CA"]);
