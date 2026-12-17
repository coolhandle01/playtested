import {
  calculateTesterTipFeePence,
  testerTipCountrySurchargePence,
  type TesterTipFeeRule,
} from "@/lib/tester-tips/fees";
import {
  calculateTesterTipProcessingAllowancePence,
  type TesterTipProcessingAllowanceRule,
} from "@/lib/tester-tips/processing-allowance";
import {
  convertGbpFeeRulesToChargeCurrency,
  convertGbpSurchargeToChargeCurrency,
} from "@/lib/tester-tips/local-currency-fees";

export type TesterTipMarginQuote = {
  minimumRetainedMinor: number;
  fxRate: number;
  fxSource: string;
  referenceDate: string | null;
};

export function calculateLocalCurrencyTesterTipPricing(args: {
  tipAmountMinor: number;
  payoutCountry: string;
  chargeCurrency: string;
  settlementCurrency: string;
  cardOriginPricing: string;
  cardCountryEstimate: string;
  feeRules: TesterTipFeeRule[];
  allowanceRule: TesterTipProcessingAllowanceRule;
  marginQuote: TesterTipMarginQuote;
  previewOnly?: boolean;
}) {
  const currency = args.chargeCurrency.trim().toLowerCase();
  const payoutCountry = args.payoutCountry.trim().toUpperCase();
  if (!currency || currency !== args.settlementCurrency.trim().toLowerCase()) {
    throw new Error("Tester tips require matching charge and payout settlement currencies.");
  }
  if (!Number.isSafeInteger(args.tipAmountMinor) || args.tipAmountMinor <= 0) {
    throw new Error("A valid local-currency tip amount is required.");
  }
  if (!Number.isSafeInteger(args.marginQuote.minimumRetainedMinor) ||
      args.marginQuote.minimumRetainedMinor < 1 ||
      !Number.isFinite(args.marginQuote.fxRate) || args.marginQuote.fxRate <= 0 ||
      !args.marginQuote.fxSource.trim()) {
    throw new Error("A verified minimum-margin FX quote is required.");
  }
  if (currency !== "gbp" && !args.marginQuote.referenceDate) {
    throw new Error("The ECB FX reference date is required for local-currency pricing.");
  }
  const allowanceRule = args.allowanceRule;
  const previewOnly = args.previewOnly === true;
  if (!allowanceRule ||
      (previewOnly ? allowanceRule.enabled !== false : allowanceRule.enabled !== true) ||
      allowanceRule.payout_country?.trim().toUpperCase() !== payoutCountry ||
      allowanceRule.charge_currency?.trim().toLowerCase() !== currency ||
      allowanceRule.settlement_currency?.trim().toLowerCase() !== currency ||
      allowanceRule.card_origin?.trim().toLowerCase() !== args.cardOriginPricing.trim().toLowerCase()) {
    throw new Error("The verified Stripe processing rule does not match the tester's exact payout country, charge currency, settlement currency and card-origin group.");
  }

  const fxQuote = currency === "gbp" ? null : {
    rate: args.marginQuote.fxRate,
    source: args.marginQuote.fxSource,
    verifiedAt: `${args.marginQuote.referenceDate}T00:00:00.000Z`,
  };
  const convertedRules = convertGbpFeeRulesToChargeCurrency(
    args.feeRules, currency, fxQuote ?? {
      rate: 1, source: "GBP_FIXED", verifiedAt: new Date().toISOString(),
    },
  );
  const countrySurchargeMinor = convertGbpSurchargeToChargeCurrency(
    testerTipCountrySurchargePence(payoutCountry),
    currency,
    fxQuote ?? { rate: 1, source: "GBP_FIXED", verifiedAt: new Date().toISOString() },
  );
  const minimumPlatformFeeMinor = Math.ceil(args.marginQuote.minimumRetainedMinor * 1.05);
  const scheduledPlatformFeeMinor = calculateTesterTipFeePence(
    args.tipAmountMinor,
    convertedRules,
    countrySurchargeMinor,
    { minimumTipAmountPence: 1, maximumTipAmountPence: Number.MAX_SAFE_INTEGER },
  );
  const platformFeeMinor = Math.max(scheduledPlatformFeeMinor, minimumPlatformFeeMinor);
  const processingFeeAllowanceMinor = calculateTesterTipProcessingAllowancePence(
    args.tipAmountMinor,
    platformFeeMinor,
    args.allowanceRule,
    { allowUnverifiedPreview: previewOnly },
  );
  const applicationFeeMinor = platformFeeMinor + processingFeeAllowanceMinor;
  const totalMinor = args.tipAmountMinor + applicationFeeMinor;

  const feeRulesSnapshot = convertedRules.map((rule, index) => ({
    rule_order: rule.rule_order,
    from_pence: rule.from_pence,
    to_pence: rule.to_pence,
    fee_type: rule.fee_type,
    fee_value: rule.fee_value,
    description: rule.description,
    ...(index === 0 ? {
      country_surcharge_pence: countrySurchargeMinor,
      payout_country: payoutCountry,
      charge_currency: currency,
      settlement_currency: args.settlementCurrency.trim().toLowerCase(),
      card_origin_rule: args.cardOriginPricing,
      card_country_estimate: args.cardCountryEstimate,
      processing_allowance_rule_id: args.allowanceRule.id ?? null,
      processing_fee_allowance_pence: processingFeeAllowanceMinor,
      processing_rate_bps: args.allowanceRule.processing_rate_bps,
      processing_fixed_pence: args.allowanceRule.processing_fixed_pence,
      fx_rate_bps: args.allowanceRule.fx_rate_bps,
      fx_fixed_pence: args.allowanceRule.fx_fixed_pence,
      processing_verification_reference: args.allowanceRule.verification_reference,
      pricing_preview_only: previewOnly,
      minimum_platform_retained_minor: args.marginQuote.minimumRetainedMinor,
      minimum_margin_fx_rate: args.marginQuote.fxRate,
      minimum_margin_fx_source: args.marginQuote.fxSource,
      minimum_margin_fx_reference_date: args.marginQuote.referenceDate,
      fee_schedule_source_currency: "gbp",
      fee_schedule_fx_rate: args.marginQuote.fxRate,
      fee_schedule_fx_source: args.marginQuote.fxSource,
      fee_schedule_fx_reference_date: args.marginQuote.referenceDate,
    } : {}),
  }));

  return {
    currency,
    payoutCountry,
    tipAmountMinor: args.tipAmountMinor,
    countrySurchargeMinor,
    scheduledPlatformFeeMinor,
    minimumPlatformRetainedMinor: args.marginQuote.minimumRetainedMinor,
    minimumPlatformFeeMinor,
    platformFeeMinor,
    processingFeeAllowanceMinor,
    applicationFeeMinor,
    totalMinor,
    pricingPreviewOnly: previewOnly,
    minimumMarginFxRate: args.marginQuote.fxRate,
    minimumMarginFxSource: args.marginQuote.fxSource,
    minimumMarginFxReferenceDate: args.marginQuote.referenceDate,
    feeRulesSnapshot,
  };
}
