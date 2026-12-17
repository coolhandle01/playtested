import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { requireAdmin } from "@/lib/admin-server";
import { createAdminClient, stripeV1Get, stripeV2Get } from "@/lib/tester-tips/server";
import type { TesterTipFeeRule } from "@/lib/tester-tips/fees";
import { calculateLocalCurrencyTesterTipPricing } from "@/lib/tester-tips/pricing";
import {
  getTesterTipCardOriginPricingGroup,
  TESTER_TIP_CARD_COUNTRY_ESTIMATES,
  type TesterTipCardCountryEstimate,
  getTesterTipDeveloperCurrencyForCardOrigin,
} from "@/lib/tester-tips/card-origin";
import { sendTesterPayoutSetupEmail } from "@/lib/tester-tips/payout-setup-email.mjs";
import { testerTipNotificationsEnabled } from "@/lib/tester-tips/notifications-enabled.mjs";
import { loadTesterTipSettlementCurrency } from "@/lib/tester-tips/settlement-currency";
import { formatMinorAmount, getTesterTipChargeCurrency } from "@/lib/tester-tips/currency.mjs";
import { getAdminPreviewMinimumRetainedMarginQuote, getMinimumRetainedMarginQuote } from "@/lib/tester-tips/ecb-fx";
import { getLocalTipAmountBounds } from "@/lib/tester-tips/local-currency-fees";
import { convertDeveloperTipToPayoutCurrency, convertPayoutTotalToDeveloperCurrency, getDeveloperTipAmountBounds, getUnbufferedGbpToCurrencyRate } from "@/lib/tester-tips/developer-currency";
import { estimatePublicRegionStripeFees, getPublicRegionSelfTestProcessingPreviewRule, PUBLIC_REGION_PREVIEW_COUNTRIES } from "@/lib/tester-tips/public-region-preview.mjs";


function getPublicUkSelfTestProcessingPreviewRule(
  payoutCountry: string,
  chargeCurrency: string,
  settlementCurrency: string,
  cardOrigin: string,
) {
  if (payoutCountry !== "GB" || chargeCurrency !== "gbp" || settlementCurrency !== "gbp") {
    return null;
  }
  const processingRateBpsByOrigin: Record<string, number> = {
    domestic: 280,
    eea: 250,
    international: 315,
  };
  const processingRateBps = processingRateBpsByOrigin[cardOrigin];
  if (!Number.isSafeInteger(processingRateBps)) return null;
  return {
    payout_country: "GB",
    charge_currency: "gbp",
    settlement_currency: "gbp",
    card_origin: cardOrigin,
    processing_rate_bps: processingRateBps,
    processing_fixed_pence: 20,
    fx_rate_bps: 0,
    fx_fixed_pence: 0,
    enabled: false,
    verification_reference: null,
  };
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });

  const params = new URL(request.url).searchParams;
  const amount = params.get("tipAmountPence");
  const currencyOnly = params.get("currencyOnly") === "1";
  const testId = params.get("testId") ?? "";
  const cardCountry = params.get("cardCountry")?.trim().toUpperCase() ?? "";
  const previewPayoutCountry = params.get("previewPayoutCountry")?.trim().toUpperCase() ?? "";
  const adminPreviewRequested = params.get("adminPreview") === "1";
  const requestedDeveloperCurrency = params.get("developerCurrency")?.trim().toLowerCase() ?? "";
  // The admin fee simulator may quote feedback owned by another developer,
  // but only after the same server-side administrator check used by admin APIs.
  const adminPreviewAuth = adminPreviewRequested ? await requireAdmin() : null;
  if (adminPreviewRequested && adminPreviewAuth?.status !== 200) {
    return NextResponse.json(
      { error: "Administrator access is required for the regional fee preview." },
      { status: adminPreviewAuth?.status ?? 403, headers: { "Cache-Control": "private, no-store" } },
    );
  }
  const adminPreviewAuthorized = adminPreviewRequested && adminPreviewAuth?.status === 200;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(testId)) return NextResponse.json({ error: "Invalid feedback reference." }, { status: 400 });
  if (!currencyOnly && (amount === null || !/^\d+$/.test(amount))) return NextResponse.json({ error: "Enter a valid tip amount." }, { status: 400 });
  const tipAmountPence = amount === null ? null : Number(amount);
  if (tipAmountPence !== null && (!Number.isSafeInteger(tipAmountPence) || tipAmountPence <= 0)) {
    return NextResponse.json({ error: "Enter a valid tip amount." }, { status: 400 });
  }
  if (!TESTER_TIP_CARD_COUNTRY_ESTIMATES.includes(cardCountry as TesterTipCardCountryEstimate)) {
    return NextResponse.json({ error: "Choose the country where your payment card was issued." }, { status: 400 });
  }
  try {
    const admin = createAdminClient();
    const { data: profile, error: profileError } = await admin
      .from("profiles").select("roles").eq("id", user.id).maybeSingle();
    if (profileError || (!profile?.roles?.includes("developer") && !adminPreviewAuthorized)) {
      return NextResponse.json({ error: "Developer access is required to calculate a tip." }, { status: 403 });
    }

    const { data: test, error: testError } = await admin.from("community_game_tests")
      .select("id,playtest_id,tester_id,status,review_outcome,replacement_at,feedback_usefulness")
      .eq("id", testId).maybeSingle();
    if (testError || !test) return NextResponse.json({ error: "Feedback was not found." }, { status: 404 });
    const { data: campaign, error: campaignError } = await admin.from("community_playtests")
      .select("developer_id,title").eq("id", test.playtest_id).maybeSingle();
    const selfTestQuoteOnly = test.tester_id === user.id;
    const selfTestQuoteRequested = params.get("selfTest") === "1";
    if (campaignError || !campaign || (campaign.developer_id !== user.id && !adminPreviewAuthorized) ||
        (!adminPreviewAuthorized && selfTestQuoteOnly && !currencyOnly && !selfTestQuoteRequested) ||
        (!adminPreviewAuthorized && !selfTestQuoteOnly && selfTestQuoteRequested) ||
        (adminPreviewRequested && !previewPayoutCountry)) {
      return NextResponse.json({ error: "Only the developer who owns this playtest can calculate its tip." }, { status: 403 });
    }
    if (test.status !== "reviewed" || test.review_outcome !== "accepted" ||
        test.replacement_at !== null || test.feedback_usefulness !== "useful") {
      return NextResponse.json({ error: "Tips are available only for accepted feedback marked Useful." }, { status: 409 });
    }

    // Admin previews are authorised by requireAdmin() above and are always
    // quote-only, even when the campaign belongs to another developer. They
    // deliberately do not inspect the real tester's connected account.
    // Ordinary quotes retain the campaign-owner requirement.
    const developerCurrency = getTesterTipDeveloperCurrencyForCardOrigin(cardCountry as TesterTipCardCountryEstimate);
    if (!currencyOnly && requestedDeveloperCurrency !== developerCurrency) {
      return NextResponse.json({ error: "The selected card region and developer tip currency do not match. Refresh the tip amount and try again." }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
    }
    if (previewPayoutCountry && (selfTestQuoteOnly || adminPreviewRequested)) {
      if (!PUBLIC_REGION_PREVIEW_COUNTRIES.includes(previewPayoutCountry)) {
        return NextResponse.json({ error: "Choose UK, EEA / Europe, USA or Canada for the simulated tester payout location." }, { status: 400 });
      }
      const simulatedCurrency = getTesterTipChargeCurrency(previewPayoutCountry);
      if (!simulatedCurrency) {
        return NextResponse.json({ error: "The selected preview region does not have a supported local payout currency." }, { status: 400 });
      }
      const marginQuote = adminPreviewAuthorized
        ? await getAdminPreviewMinimumRetainedMarginQuote(simulatedCurrency)
        : await getMinimumRetainedMarginQuote(simulatedCurrency);
      const developerMarginQuote = developerCurrency === simulatedCurrency
        ? marginQuote
        : adminPreviewAuthorized
          ? await getAdminPreviewMinimumRetainedMarginQuote(developerCurrency)
          : await getMinimumRetainedMarginQuote(developerCurrency);
      const { minimumTipMinor, maximumTipMinor } = getLocalTipAmountBounds(
        simulatedCurrency, marginQuote.fxRate,
      );
      const payoutRate = getUnbufferedGbpToCurrencyRate(marginQuote);
      const developerRate = getUnbufferedGbpToCurrencyRate(developerMarginQuote);
      const displayBounds = getDeveloperTipAmountBounds(developerRate);
      if (currencyOnly) {
        return NextResponse.json({
          currency: developerCurrency,
          developerCurrency,
          chargeCurrency: simulatedCurrency,
          payoutCurrency: simulatedCurrency,
          settlementCurrency: simulatedCurrency,
          selfTestQuoteOnly: selfTestQuoteOnly && !adminPreviewAuthorized,
          payoutCountry: previewPayoutCountry,
          simulatedPayoutCountry: true,
          minimumTipAmountPence: displayBounds.minimumTipMinor,
          maximumTipAmountPence: displayBounds.maximumTipMinor,
          minimumMarginFxSource: developerMarginQuote.fxSource,
          minimumMarginFxReferenceDate: developerMarginQuote.fxReferenceDate,
          minimumMarginFxBufferBps: developerMarginQuote.fxBufferBps,
          presetTipAmountsPence: displayBounds.presetTipAmountsMinor,
        }, { headers: { "Cache-Control": "private, no-store" } });
      }
      if (tipAmountPence === null || tipAmountPence < displayBounds.minimumTipMinor ||
          tipAmountPence > displayBounds.maximumTipMinor) {
        return NextResponse.json({
          error: `Choose a tip between ${formatMinorAmount(displayBounds.minimumTipMinor, developerCurrency)} and ${formatMinorAmount(displayBounds.maximumTipMinor, developerCurrency)}.`,
          code: "TIP_AMOUNT_OUT_OF_RANGE",
          currency: developerCurrency,
          minimumTipAmountPence: displayBounds.minimumTipMinor,
          maximumTipAmountPence: displayBounds.maximumTipMinor,
        }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
      }
      const payoutTipAmountMinor = convertDeveloperTipToPayoutCurrency(tipAmountPence, developerRate, payoutRate);
      if (payoutTipAmountMinor < minimumTipMinor || payoutTipAmountMinor > maximumTipMinor) {
        return NextResponse.json({
          error: "The converted tester reward falls outside the supported payout range. Adjust the tip amount and try again.",
          code: "CONVERTED_TIP_AMOUNT_OUT_OF_RANGE",
        }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
      }

      const cardOriginPricing = getTesterTipCardOriginPricingGroup(
        previewPayoutCountry, cardCountry as TesterTipCardCountryEstimate,
      );
      const allowanceRule = getPublicRegionSelfTestProcessingPreviewRule(
        previewPayoutCountry, simulatedCurrency, simulatedCurrency, cardOriginPricing,
      );
      if (!allowanceRule) {
        return NextResponse.json(
          { error: "No public pricing benchmark is configured for this exact regional combination." },
          { status: 503, headers: { "Cache-Control": "private, no-store" } },
        );
      }
      const { data: previewFeeRules, error: previewFeeRulesError } = await admin.rpc("tester_tip_get_fee_rules");
      if (previewFeeRulesError) throw previewFeeRulesError;
      const pricing = calculateLocalCurrencyTesterTipPricing({
        tipAmountMinor: payoutTipAmountMinor,
        payoutCountry: previewPayoutCountry,
        chargeCurrency: simulatedCurrency,
        settlementCurrency: simulatedCurrency,
        cardOriginPricing,
        cardCountryEstimate: cardCountry,
        feeRules: (previewFeeRules ?? []) as TesterTipFeeRule[],
        allowanceRule,
        previewOnly: true,
        marginQuote: {
          minimumRetainedMinor: marginQuote.minimumRetainedMinor,
          fxRate: marginQuote.fxRate,
          fxSource: marginQuote.fxSource,
          referenceDate: marginQuote.fxReferenceDate,
        },
      });
      const estimatedStripeFees = estimatePublicRegionStripeFees(pricing.totalMinor, allowanceRule);
      return NextResponse.json({
        tipAmountPence: pricing.tipAmountMinor,
        developerAmountPence: tipAmountPence,
        developerCurrency,
        developerTotalEquivalentPence: convertPayoutTotalToDeveloperCurrency(pricing.totalMinor, developerRate, payoutRate),
        platformFeePence: pricing.platformFeeMinor,
        processingFeeAllowancePence: pricing.processingFeeAllowanceMinor,
        applicationFeeAmountPence: pricing.applicationFeeMinor,
        totalAmountPence: pricing.totalMinor,
        countrySurchargePence: pricing.countrySurchargeMinor,
        payoutCountry: previewPayoutCountry,
        simulatedPayoutCountry: true,
        chargeCurrency: pricing.currency,
        currency: pricing.currency,
        settlementCurrency: simulatedCurrency,
        cardOriginPricing,
        cardCountryEstimate: cardCountry,
        processingRateBps: allowanceRule.processing_rate_bps,
        processingFixedMinor: allowanceRule.processing_fixed_pence,
        fxRateBps: allowanceRule.fx_rate_bps,
        fxFixedMinor: allowanceRule.fx_fixed_pence,
        estimatedStripeProcessingFeeMinor: estimatedStripeFees.processingFeeMinor,
        estimatedStripeFxFeeMinor: estimatedStripeFees.fxFeeMinor,
        minimumPlatformRetainedMinor: pricing.minimumPlatformRetainedMinor,
        minimumPlatformFeePence: pricing.minimumPlatformFeeMinor,
        minimumMarginFxRate: pricing.minimumMarginFxRate,
        minimumMarginFxSource: pricing.minimumMarginFxSource,
        minimumMarginFxReferenceDate: pricing.minimumMarginFxReferenceDate,
        minimumMarginFxBufferBps: marginQuote.fxBufferBps,
        minimumTipAmountPence: minimumTipMinor,
        maximumTipAmountPence: maximumTipMinor,
        pricingPreviewOnly: true,
        pricingSourceUrl: allowanceRule.public_pricing_source_url,
        pricingBasis: `${allowanceRule.public_pricing_label}. Indicative public Stripe online card list pricing, not an account-specific Stripe Connect quote. The domestic UK / EEA estimate uses the published premium-card ceiling. The GBP-to-local minimum-margin conversion uses ECB reference rates dated ${marginQuote.fxReferenceDate ?? "not applicable"} with a ${marginQuote.fxBufferBps} bps safety buffer (${marginQuote.fxSource}). This model assumes the charge and connected-account settlement currencies match, so it does not add Stripe's currency-conversion surcharge. Platform-level FX, bank-payout costs, account-specific / negotiated pricing and fixed connected-account fees are not included.`,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const { data: payoutRows, error: payoutError } = await admin.rpc("tester_tip_get_merchant_account", { p_tester_id: test.tester_id });
    if (payoutError) throw payoutError;
    const accountId = payoutRows?.[0]?.merchant_stripe_account_id as string | undefined;
    if (!accountId) {
      const { data: legacyRows, error: legacyError } = await admin.rpc("tester_tip_has_legacy_express_account", {
        p_tester_id: test.tester_id,
      });
      if (legacyError) throw legacyError;
      const hasLegacyExpressAccount = legacyRows === true || legacyRows?.[0]?.has_legacy_express_account === true;
      if (testerTipNotificationsEnabled() && !currencyOnly && !selfTestQuoteOnly) {
        const notificationRpc = hasLegacyExpressAccount
          ? "notify_tester_tip_standard_account_required"
          : "notify_tester_tip_payout_setup_required";
        const { error: notificationError } = await admin.rpc(notificationRpc, {
          p_test_id: test.id, p_developer_id: user.id, p_tip_amount_pence: tipAmountPence,
        });
        if (notificationError) throw notificationError;
        await sendTesterPayoutSetupEmail({
          admin, testerId: test.tester_id, testId: test.id, gameTitle: campaign.title,
          hasLegacyAccount: hasLegacyExpressAccount,
        });
      }
      return NextResponse.json({
        error: hasLegacyExpressAccount
          ? "This tester must set up a new Stripe payout account before they can receive tips. No payment has been started or charged."
          : "This tester needs to set up Stripe payouts before they can receive tips. No payment has been started or charged.",
        code: hasLegacyExpressAccount ? "TESTER_STANDARD_PAYOUT_SETUP_REQUIRED" : "TESTER_PAYOUT_SETUP_REQUIRED",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    const stripeAccount = await stripeV2Get(`core/accounts/${encodeURIComponent(accountId)}`, [
      "configuration.merchant", "requirements", "identity", "defaults",
    ]);
    const cardPaymentsStatus = stripeAccount.configuration?.merchant?.capabilities?.card_payments?.status;
    const connectedDefaults = stripeAccount.defaults as Record<string, unknown> | undefined;
    const connectedResponsibilities = connectedDefaults?.responsibilities as Record<string, unknown> | undefined;
    const feesCollector = connectedResponsibilities?.fees_collector;
    const lossesCollector = connectedResponsibilities?.losses_collector;
    const dashboard = stripeAccount.dashboard;
    if (feesCollector !== "stripe" || lossesCollector !== "stripe" || dashboard !== "full") {
      return NextResponse.json({
        error: "This tester's Stripe account is not configured for Stripe-managed pricing and Stripe-covered negative balances. No payment has been started or charged.",
        code: "TESTER_STRIPE_PRICING_CONFIGURATION_REQUIRED",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    // Merchant accounts use direct charges. Stripe's v2 readiness check is
    // configuration.merchant.capabilities.card_payments.status.
    if (cardPaymentsStatus !== "active") {
      if (testerTipNotificationsEnabled() && !currencyOnly && !selfTestQuoteOnly) {
        const { error: notificationError } = await admin.rpc("notify_tester_tip_standard_account_required", {
          p_test_id: test.id, p_developer_id: user.id, p_tip_amount_pence: tipAmountPence,
        });
        if (notificationError) throw notificationError;
        await sendTesterPayoutSetupEmail({
          admin, testerId: test.tester_id, testId: test.id, gameTitle: campaign.title,
          hasLegacyAccount: false,
        });
      }
      return NextResponse.json({
        error: "This tester's Stripe merchant account is not yet authorised to accept direct card payments. They must complete Stripe setup before a tip can be sent. No payment has been started or charged.",
        code: "TESTER_STANDARD_PAYOUT_SETUP_REQUIRED",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    const payoutsStatus = stripeAccount.configuration?.merchant?.capabilities?.stripe_balance?.payouts?.status;
    if (payoutsStatus !== "active") {
      if (testerTipNotificationsEnabled() && !currencyOnly && !selfTestQuoteOnly) {
        const { error: notificationError } = await admin.rpc("notify_tester_tip_standard_account_required", {
          p_test_id: test.id, p_developer_id: user.id, p_tip_amount_pence: tipAmountPence,
        });
        if (notificationError) throw notificationError;
        await sendTesterPayoutSetupEmail({
          admin, testerId: test.tester_id, testId: test.id, gameTitle: campaign.title,
          hasLegacyAccount: false,
        });
      }
      return NextResponse.json({
        error: "Stripe has not yet enabled bank payouts for this tester account. They must complete Stripe verification before a tip can be sent. No payment has been started or charged.",
        code: "TESTER_STANDARD_PAYOUT_SETUP_REQUIRED",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    const country = typeof stripeAccount.identity?.country === "string" ? stripeAccount.identity.country.toUpperCase() : "";
    if (!country) throw new Error("The tester payout country could not be confirmed.");
    const chargeCurrency = getTesterTipChargeCurrency(country);
    if (!chargeCurrency) {
      return NextResponse.json({
        error: "Tester tips are not enabled for this Stripe payout country.",
        code: "TESTER_PAYOUT_COUNTRY_NOT_SUPPORTED",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    const marginQuote = await getMinimumRetainedMarginQuote(chargeCurrency);
    const developerMarginQuote = developerCurrency === chargeCurrency
      ? marginQuote : await getMinimumRetainedMarginQuote(developerCurrency);
    const { minimumTipMinor, maximumTipMinor } = getLocalTipAmountBounds(
      chargeCurrency, marginQuote.fxRate,
    );
    const payoutRate = getUnbufferedGbpToCurrencyRate(marginQuote);
    const developerRate = getUnbufferedGbpToCurrencyRate(developerMarginQuote);
    const displayBounds = getDeveloperTipAmountBounds(developerRate);

    let settlementCurrency = "";
    try {
      const settlement = await loadTesterTipSettlementCurrency(accountId, stripeV1Get, chargeCurrency);
      settlementCurrency = settlement.settlementCurrency;
    } catch {
      return NextResponse.json({
        error: "Stripe's primary settlement currency and bank-account setup could not be verified. No payment has been started.",
        code: "TESTER_SETTLEMENT_CURRENCY_UNVERIFIED",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    if (settlementCurrency !== chargeCurrency) {
      return NextResponse.json({
        error: `This tester's Stripe payout account settles in ${settlementCurrency.toUpperCase()}, not ${chargeCurrency.toUpperCase()}. Local-currency tips require matching charge and payout currencies. No payment has been started.`,
        code: "TESTER_SETTLEMENT_CURRENCY_MISMATCH",
      }, { status: 409, headers: { "Cache-Control": "private, no-store" } });
    }
    if (currencyOnly) {
      return NextResponse.json({
        currency: developerCurrency,
        developerCurrency,
        chargeCurrency,
        payoutCurrency: chargeCurrency,
        selfTestQuoteOnly,
        settlementCurrency,
        payoutCountry: country,
        minimumTipAmountPence: displayBounds.minimumTipMinor,
        maximumTipAmountPence: displayBounds.maximumTipMinor,
        minimumMarginFxSource: developerMarginQuote.fxSource,
        minimumMarginFxReferenceDate: developerMarginQuote.fxReferenceDate,
        minimumMarginFxBufferBps: developerMarginQuote.fxBufferBps,
        presetTipAmountsPence: displayBounds.presetTipAmountsMinor,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }
    if (tipAmountPence === null) {
      return NextResponse.json({ error: "Enter a valid tip amount." }, { status: 400 });
    }
    if (tipAmountPence < displayBounds.minimumTipMinor || tipAmountPence > displayBounds.maximumTipMinor) {
      return NextResponse.json({
        error: `Choose a tip between ${formatMinorAmount(displayBounds.minimumTipMinor, developerCurrency)} and ${formatMinorAmount(displayBounds.maximumTipMinor, developerCurrency)}.`,
        code: "TIP_AMOUNT_OUT_OF_RANGE",
        currency: developerCurrency,
        minimumTipAmountPence: displayBounds.minimumTipMinor,
        maximumTipAmountPence: displayBounds.maximumTipMinor,
      }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
    }
    const payoutTipAmountMinor = convertDeveloperTipToPayoutCurrency(tipAmountPence, developerRate, payoutRate);
    if (payoutTipAmountMinor < minimumTipMinor || payoutTipAmountMinor > maximumTipMinor) {
      return NextResponse.json({
        error: "The converted tester reward falls outside the supported payout range. Adjust the tip amount and try again.",
        code: "CONVERTED_TIP_AMOUNT_OUT_OF_RANGE",
      }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
    }

    const cardOriginPricing = getTesterTipCardOriginPricingGroup(
      country, cardCountry as TesterTipCardCountryEstimate,
    );
    const { data: rules, error: rulesError } = await admin.rpc("tester_tip_get_fee_rules");
    if (rulesError) throw rulesError;
    const { data: allowanceRows, error: allowanceError } = await admin.rpc("tester_tip_get_processing_allowance_rule", {
      p_payout_country: country, p_charge_currency: chargeCurrency,
      p_settlement_currency: settlementCurrency, p_card_origin: cardOriginPricing,
    });
    if (allowanceError) throw allowanceError;
    const configuredAllowanceRule = Array.isArray(allowanceRows) ? allowanceRows[0] : null;
    let allowanceRule = configuredAllowanceRule;
    let pricingPreviewOnly = false;
    if ((!allowanceRule || allowanceRule.enabled !== true) && selfTestQuoteOnly) {
      const previewRule = getPublicUkSelfTestProcessingPreviewRule(
        country, chargeCurrency, settlementCurrency, cardOriginPricing,
      );
      if (previewRule) {
        allowanceRule = previewRule;
        pricingPreviewOnly = true;
      }
    }
    if (!allowanceRule || (allowanceRule.enabled !== true && !pricingPreviewOnly)) {
      return NextResponse.json(
        { error: "Stripe processing pricing has not been verified for this tester payout route. No payment has been started." },
        { status: 503, headers: { "Cache-Control": "private, no-store" } },
      );
    }
    const pricing = calculateLocalCurrencyTesterTipPricing({
      tipAmountMinor: payoutTipAmountMinor,
      payoutCountry: country,
      chargeCurrency,
      settlementCurrency,
      cardOriginPricing,
      cardCountryEstimate: cardCountry,
      feeRules: (rules ?? []) as TesterTipFeeRule[],
      allowanceRule,
      previewOnly: pricingPreviewOnly,
      marginQuote: {
        minimumRetainedMinor: marginQuote.minimumRetainedMinor,
        fxRate: marginQuote.fxRate,
        fxSource: marginQuote.fxSource,
        referenceDate: marginQuote.fxReferenceDate,
      },
    });
    const estimatedStripeFees = pricingPreviewOnly
      ? estimatePublicRegionStripeFees(pricing.totalMinor, allowanceRule)
      : null;
    return NextResponse.json({
      tipAmountPence: pricing.tipAmountMinor,
      developerAmountPence: tipAmountPence,
      developerCurrency,
      developerTotalEquivalentPence: convertPayoutTotalToDeveloperCurrency(pricing.totalMinor, developerRate, payoutRate),
      platformFeePence: pricing.platformFeeMinor,
      processingFeeAllowancePence: pricing.processingFeeAllowanceMinor,
      applicationFeeAmountPence: pricing.applicationFeeMinor,
      totalAmountPence: pricing.totalMinor,
      countrySurchargePence: pricing.countrySurchargeMinor,
      estimatedStripeProcessingFeeMinor: estimatedStripeFees?.processingFeeMinor ?? null,
      estimatedStripeFxFeeMinor: estimatedStripeFees?.fxFeeMinor ?? null,
      payoutCountry: country,
      chargeCurrency: pricing.currency,
      currency: pricing.currency,
      settlementCurrency,
      cardOriginPricing,
      cardCountryEstimate: cardCountry,
      minimumPlatformRetainedMinor: pricing.minimumPlatformRetainedMinor,
      minimumPlatformFeePence: pricing.minimumPlatformFeeMinor,
      minimumMarginFxRate: pricing.minimumMarginFxRate,
      minimumMarginFxSource: pricing.minimumMarginFxSource,
      minimumMarginFxReferenceDate: pricing.minimumMarginFxReferenceDate,
      minimumTipAmountPence: minimumTipMinor,
      maximumTipAmountPence: maximumTipMinor,
      pricingPreviewOnly,
      pricingBasis: pricingPreviewOnly
        ? "Public UK Stripe online card pricing baseline. UK domestic uses the premium-card ceiling; EEA and international rates use published UK online card rates. This is an estimate, not account-specific verification."
        : "Dated account-specific Stripe pricing evidence.",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "Unable to calculate the tip.";
    return NextResponse.json({ error: message }, { status: 400, headers: { "Cache-Control": "private, no-store" } });
  }
}
