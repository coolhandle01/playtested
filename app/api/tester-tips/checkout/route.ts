import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { createAdminClient, stripeV1Get, stripeV2Get, stripePostForm } from "@/lib/tester-tips/server";
import type { TesterTipFeeRule } from "@/lib/tester-tips/fees";
import { hasTrustedOrigin } from "@/lib/request-origin";
import { calculateLocalCurrencyTesterTipPricing } from "@/lib/tester-tips/pricing";
import {
  getTesterTipCardOriginPricingGroup,
  TESTER_TIP_CARD_COUNTRY_ESTIMATES,
  type TesterTipCardCountryEstimate,
} from "@/lib/tester-tips/card-origin";
import { sendTesterPayoutSetupEmail } from "@/lib/tester-tips/payout-setup-email.mjs";
import { testerTipNotificationsEnabled } from "@/lib/tester-tips/notifications-enabled.mjs";
import {
  loadTesterTipSettlementCurrency,
  readTesterTipChargeCurrencySnapshot,
  readTesterTipSettlementCurrencySnapshot,
} from "@/lib/tester-tips/settlement-currency";
import { formatMinorAmount, getTesterTipChargeCurrency } from "@/lib/tester-tips/currency.mjs";
import { getMinimumRetainedMarginQuote } from "@/lib/tester-tips/ecb-fx";
import { getLocalTipAmountBounds } from "@/lib/tester-tips/local-currency-fees";


const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  if (!hasTrustedOrigin(request)) return reply(403, { error: "Request origin could not be verified." });
  if (!request.headers.get("content-type")?.startsWith("application/json")) return reply(415, { error: "Expected JSON." });
  if (Number(request.headers.get("content-length") ?? 0) > 512) return reply(413, { error: "Request too large." });

  let testId = "";
  let tipAmountPence = 0;
  let requestedReturnUrl = "";
  let cardCountryEstimate: string = "GB";
  try {
    const raw = await request.text();
    if (raw.length > 512) return reply(413, { error: "Request too large." });
    const body = JSON.parse(raw);
    testId = typeof body?.testId === "string" ? body.testId : "";
    tipAmountPence = Number(body?.tipAmountPence);
    requestedReturnUrl = typeof body?.returnUrl === "string" ? body.returnUrl : "";
    cardCountryEstimate = typeof body?.cardCountryEstimate === "string"
      ? body.cardCountryEstimate.trim().toUpperCase() : "GB";
  } catch {
    return reply(400, { error: "Invalid request." });
  }
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(testId)) {
    return reply(400, { error: "Invalid feedback reference." });
  }
  if (!Number.isSafeInteger(tipAmountPence) || tipAmountPence <= 0) {
    return reply(400, { error: "Enter a valid tip amount." });
  }
  if (!TESTER_TIP_CARD_COUNTRY_ESTIMATES.includes(cardCountryEstimate as TesterTipCardCountryEstimate)) {
    return reply(400, { error: "Choose the country where your payment card was issued." });
  }

  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return reply(401, { error: "Please sign in first." });

  try {
    const admin = createAdminClient();
    const pauseState = async () => {
      const { data, error } = await admin.rpc("admin_get_tester_tipping_pause_state");
      if (error || !data?.[0]) throw error ?? new Error("Tipping status could not be confirmed.");
      return data[0].is_paused === true;
    };
    if (await pauseState()) return reply(503, { error: "Tester tipping is temporarily paused. No payment has been started." });

    const { data: profile, error: profileError } = await admin.from("profiles")
      .select("roles").eq("id", user.id).maybeSingle();
    if (profileError || !profile?.roles?.includes("developer")) {
      return reply(403, { error: "Developer access is required to send a tip." });
    }

    const { data: test, error: testError } = await admin.from("community_game_tests")
      .select("id,playtest_id,tester_id,status,review_outcome,replacement_at,feedback_usefulness")
      .eq("id", testId).maybeSingle();
    if (testError || !test) return reply(404, { error: "Accepted feedback was not found." });
    const { data: campaign, error: campaignError } = await admin.from("community_playtests")
      .select("id,developer_id,title").eq("id", test.playtest_id).maybeSingle();
    if (campaignError || !campaign || campaign.developer_id !== user.id) {
      return reply(403, { error: "Only the developer who owns this playtest can tip its tester." });
    }
    if (test.status !== "reviewed" || test.review_outcome !== "accepted" ||
        test.replacement_at !== null || test.feedback_usefulness !== "useful") {
      return reply(409, { error: "Tips are available only for accepted feedback marked Useful." });
    }
    if (test.tester_id === user.id) return reply(403, { error: "You cannot tip your own feedback." });

    const { data: payoutRows, error: payoutError } = await admin.rpc("tester_tip_get_merchant_account", { p_tester_id: test.tester_id });
    if (payoutError) throw payoutError;
    const connectedAccountId = payoutRows?.[0]?.merchant_stripe_account_id as string | undefined;
    if (!connectedAccountId) {
      const { data: legacyRows, error: legacyError } = await admin.rpc("tester_tip_has_legacy_express_account", {
        p_tester_id: test.tester_id,
      });
      if (legacyError) throw legacyError;
      const hasLegacyExpressAccount = legacyRows === true || legacyRows?.[0]?.has_legacy_express_account === true;

      if (testerTipNotificationsEnabled()) {
        const notificationRpc = hasLegacyExpressAccount
          ? "notify_tester_tip_standard_account_required"
          : "notify_tester_tip_payout_setup_required";
        const { error: notificationError } = await admin.rpc(notificationRpc, {
          p_test_id: test.id,
          p_developer_id: user.id,
          p_tip_amount_pence: tipAmountPence,
        });
        if (notificationError) throw notificationError;
        await sendTesterPayoutSetupEmail({ admin, testerId: test.tester_id, testId: test.id, gameTitle: campaign.title, hasLegacyAccount: hasLegacyExpressAccount });
      }
      return reply(409, {
        error: hasLegacyExpressAccount
          ? "This tester must set up a new Stripe payout account before they can receive new tips."
          : "This tester needs to set up Stripe payouts before they can receive tips.",
        code: hasLegacyExpressAccount ? "TESTER_STANDARD_PAYOUT_SETUP_REQUIRED" : "TESTER_PAYOUT_SETUP_REQUIRED",
      });
    }
    const stripeAccount = await stripeV2Get(`core/accounts/${encodeURIComponent(connectedAccountId)}`, [
      "configuration.merchant", "requirements", "identity", "defaults",
    ]);
    const cardPaymentsStatus = stripeAccount.configuration?.merchant?.capabilities?.card_payments?.status;
    // The connected account must use Stripe-managed pricing. Verify its
    // immutable v2 responsibilities again immediately before checkout.
    const connectedDefaults = stripeAccount.defaults as Record<string, unknown> | undefined;
    const connectedResponsibilities = connectedDefaults?.responsibilities as Record<string, unknown> | undefined;
    const feesCollector = connectedResponsibilities?.fees_collector;
    const lossesCollector = connectedResponsibilities?.losses_collector;
    const dashboard = stripeAccount.dashboard;
    if (feesCollector !== "stripe" || lossesCollector !== "stripe" || dashboard !== "full") {
      return reply(409, {
        error: "This tester's Stripe account is not configured for Stripe-managed pricing and Stripe-covered negative balances. No payment has been started.",
        code: "TESTER_STRIPE_PRICING_CONFIGURATION_REQUIRED",
      });
    }
    // Merchant accounts use direct charges. Stripe's v2 readiness check is
    // configuration.merchant.capabilities.card_payments.status.
    if (cardPaymentsStatus !== "active") {
      if (testerTipNotificationsEnabled()) {
        const { error: notificationError } = await admin.rpc("notify_tester_tip_standard_account_required", {
          p_test_id: test.id,
          p_developer_id: user.id,
          p_tip_amount_pence: tipAmountPence,
        });
        if (notificationError) throw notificationError;
        await sendTesterPayoutSetupEmail({ admin, testerId: test.tester_id, testId: test.id, gameTitle: campaign.title, hasLegacyAccount: false });
      }
      return reply(409, {
        error: "This tester's Stripe merchant account is not yet authorised to accept direct card payments. They must complete Stripe setup before a tip can be sent.",
        code: "TESTER_STANDARD_PAYOUT_SETUP_REQUIRED",
      });
    }
    const payoutsStatus = stripeAccount.configuration?.merchant?.capabilities?.stripe_balance?.payouts?.status;
    if (payoutsStatus !== "active") {
      if (testerTipNotificationsEnabled()) {
        const { error: notificationError } = await admin.rpc("notify_tester_tip_standard_account_required", {
          p_test_id: test.id,
          p_developer_id: user.id,
          p_tip_amount_pence: tipAmountPence,
        });
        if (notificationError) throw notificationError;
        await sendTesterPayoutSetupEmail({ admin, testerId: test.tester_id, testId: test.id, gameTitle: campaign.title, hasLegacyAccount: false });
      }
      return reply(409, {
        error: "Stripe has not yet enabled bank payouts for this tester account. They must complete Stripe verification before a tip can be sent. No payment has been started.",
        code: "TESTER_STANDARD_PAYOUT_SETUP_REQUIRED",
      });
    }

    const payoutCountry = typeof stripeAccount.identity?.country === "string" ? stripeAccount.identity.country.toUpperCase() : "";
    if (!payoutCountry) return reply(409, { error: "The tester payout country could not be confirmed. Please ask them to complete payout setup again." });

    const chargeCurrency = getTesterTipChargeCurrency(payoutCountry);
    if (!chargeCurrency) {
      return reply(409, {
        error: "Tester tips are not enabled for this Stripe payout country.",
        code: "TESTER_PAYOUT_COUNTRY_NOT_SUPPORTED",
      });
    }
    // Re-verify the connected account's actual settlement currency and every
    // external bank account immediately before checkout. No cross-currency
    // tester settlement is accepted by the automatic refund path.
    let settlementCurrency = "";
    try {
      const settlement = await loadTesterTipSettlementCurrency(connectedAccountId, stripeV1Get, chargeCurrency);
      settlementCurrency = settlement.settlementCurrency;
    } catch {
      return reply(409, {
        error: "Stripe's primary settlement currency and bank-account setup could not be verified. No payment has been started.",
        code: "TESTER_SETTLEMENT_CURRENCY_UNVERIFIED",
      });
    }
    if (settlementCurrency !== chargeCurrency) {
      return reply(409, {
        error: `This tester's Stripe payout account settles in ${settlementCurrency.toUpperCase()}, not ${chargeCurrency.toUpperCase()}. Local-currency tips require matching charge and payout currencies. No payment has been started.`,
        code: "TESTER_SETTLEMENT_CURRENCY_MISMATCH",
      });
    }

    // Recover an existing tip before consulting mutable pricing configuration.
    // Once a checkout has been created, retries must use its persisted amounts,
    // even if an administrator later disables or changes the allowance rule.
    const { data: recoveryRows, error: recoveryError } = await admin.rpc("tester_tip_get_checkout_recovery_v2", {
      p_test_id: test.id, p_developer_id: user.id,
    });
    if (recoveryError) throw recoveryError;
    const recoveredTip = Array.isArray(recoveryRows) ? recoveryRows[0] ?? null : null;
    if (recoveredTip) {
      const { data: savedSnapshot, error: savedSnapshotError } = await admin
        .schema("playtested_studios")
        .from("tester_tips")
        .select("fee_rules_snapshot")
        .eq("id", recoveredTip.id)
        .maybeSingle();
      if (savedSnapshotError || !savedSnapshot) {
        return reply(409, {
          error: "The saved checkout pricing snapshot could not be verified. Please contact support before retrying.",
          code: "TESTER_CHECKOUT_SETTLEMENT_SNAPSHOT_MISSING",
        });
      }
      let savedSettlementCurrency = "";
      try {
        savedSettlementCurrency = readTesterTipSettlementCurrencySnapshot(savedSnapshot.fee_rules_snapshot);
      } catch {
        return reply(409, {
          error: "The saved checkout does not contain verified settlement-currency evidence. Please contact support before retrying.",
          code: "TESTER_CHECKOUT_SETTLEMENT_SNAPSHOT_MISSING",
        });
      }
      if (savedSettlementCurrency !== settlementCurrency) {
        return reply(409, {
          error: "The tester's Stripe settlement currency has changed since this checkout was created. Please request a fresh quote.",
          code: "TESTER_CHECKOUT_SETTLEMENT_CURRENCY_CHANGED",
        });
      }
      let savedChargeCurrency = "";
      try {
        savedChargeCurrency = readTesterTipChargeCurrencySnapshot(savedSnapshot.fee_rules_snapshot);
      } catch {
        return reply(409, {
          error: "The saved checkout does not contain verified charge-currency evidence. Please contact support before retrying.",
          code: "TESTER_CHECKOUT_CHARGE_CURRENCY_SNAPSHOT_MISSING",
        });
      }
      if (savedChargeCurrency !== chargeCurrency ||
          String(recoveredTip.currency ?? "").trim().toLowerCase() !== savedChargeCurrency) {
        return reply(409, {
          error: "The tester's payout country or charge currency has changed since this checkout was created. Please request a fresh quote.",
          code: "TESTER_CHECKOUT_CHARGE_CURRENCY_CHANGED",
        });
      }
    }

    let platformFeePence: number;
    let processingFeeAllowancePence: number;
    let applicationFeeAmountPence: number;
    let totalAmountPence: number;
    let feeSnapshot: Record<string, unknown>[];
    const marginQuote = recoveredTip ? {
      minimumRetainedMinor: Number(recoveredTip.minimum_platform_retained_minor),
      fxRate: Number(recoveredTip.minimum_margin_fx_rate),
      fxSource: String(recoveredTip.minimum_margin_fx_source ?? ""),
      fxReferenceDate: typeof recoveredTip.minimum_margin_fx_reference_date === "string"
        ? recoveredTip.minimum_margin_fx_reference_date : null,
    } : await getMinimumRetainedMarginQuote(chargeCurrency);
    if (!Number.isSafeInteger(marginQuote.minimumRetainedMinor) ||
        marginQuote.minimumRetainedMinor < 1 || !Number.isFinite(marginQuote.fxRate) ||
        marginQuote.fxRate <= 0 || !marginQuote.fxSource.trim() ||
        (chargeCurrency !== "gbp" && !marginQuote.fxReferenceDate)) {
      return reply(409, {
        error: "The saved or current minimum-margin FX evidence is incomplete. Please request a fresh quote.",
        code: "TESTER_CHECKOUT_MARGIN_SNAPSHOT_INVALID",
      });
    }
    const { minimumTipMinor, maximumTipMinor } = getLocalTipAmountBounds(chargeCurrency, marginQuote.fxRate);
    if (recoveredTip) {
      const savedTipAmount = Number(recoveredTip.tip_amount_pence);
      platformFeePence = Number(recoveredTip.platform_fee_pence);
      processingFeeAllowancePence = Number(recoveredTip.processing_fee_allowance_pence);
      applicationFeeAmountPence = Number(recoveredTip.application_fee_amount_pence);
      totalAmountPence = Number(recoveredTip.total_amount_pence);
      if (!Number.isSafeInteger(savedTipAmount) || savedTipAmount < minimumTipMinor || savedTipAmount > maximumTipMinor ||
          !Number.isSafeInteger(platformFeePence) || platformFeePence < 0 ||
          !Number.isSafeInteger(processingFeeAllowancePence) || processingFeeAllowancePence < 0 ||
          applicationFeeAmountPence !== platformFeePence + processingFeeAllowancePence ||
          totalAmountPence !== savedTipAmount + applicationFeeAmountPence) {
        throw new Error("The saved checkout pricing snapshot is invalid. Please contact support.");
      }
      tipAmountPence = savedTipAmount;
      feeSnapshot = [];
    } else {
      if (tipAmountPence < minimumTipMinor || tipAmountPence > maximumTipMinor) {
        return reply(400, { error: `Choose a tip between ${formatMinorAmount(minimumTipMinor, chargeCurrency)} and ${formatMinorAmount(maximumTipMinor, chargeCurrency)}.` });
      }
      const { data: rules, error: rulesError } = await admin.rpc("tester_tip_get_fee_rules");
      if (rulesError) throw rulesError;
      const cardOriginPricing = getTesterTipCardOriginPricingGroup(
        payoutCountry, cardCountryEstimate as TesterTipCardCountryEstimate,
      );
      const { data: allowanceRows, error: allowanceError } = await admin.rpc("tester_tip_get_processing_allowance_rule", {
        p_payout_country: payoutCountry, p_charge_currency: chargeCurrency,
        p_settlement_currency: settlementCurrency, p_card_origin: cardOriginPricing,
      });
      if (allowanceError) throw allowanceError;
      const allowanceRule = Array.isArray(allowanceRows) ? allowanceRows[0] : null;
      if (!allowanceRule) return reply(503, { error: "Stripe processing pricing has not been verified for this tester payout route. No payment has been started." });
      const pricing = calculateLocalCurrencyTesterTipPricing({
        tipAmountMinor: tipAmountPence, payoutCountry, chargeCurrency, settlementCurrency,
        cardOriginPricing, cardCountryEstimate,
        feeRules: (rules ?? []) as TesterTipFeeRule[], allowanceRule,
        marginQuote: {
          minimumRetainedMinor: marginQuote.minimumRetainedMinor,
          fxRate: marginQuote.fxRate,
          fxSource: marginQuote.fxSource,
          referenceDate: marginQuote.fxReferenceDate,
        },
      });
      platformFeePence = pricing.platformFeeMinor;
      processingFeeAllowancePence = pricing.processingFeeAllowanceMinor;
      applicationFeeAmountPence = pricing.applicationFeeMinor;
      totalAmountPence = pricing.totalMinor;
      feeSnapshot = pricing.feeRulesSnapshot;
    }
    const origin = request.headers.get("origin")!;
    let successUrl = new URL("/account", origin);
    let cancelUrl = new URL("/account", origin);
    if (requestedReturnUrl.startsWith("/") && !requestedReturnUrl.startsWith("//")) {
      try {
        const candidate = new URL(requestedReturnUrl, origin);
        if (candidate.origin === origin && !candidate.pathname.startsWith("/api/")) {
          successUrl = candidate;
          cancelUrl = new URL(candidate.toString());
        }
      } catch { /* Fall back to the account page. */ }
    }
    successUrl.searchParams.set("tip", "success");
    cancelUrl.searchParams.set("tip", "cancelled");

    const createLedger = () => admin.rpc("tester_tip_create_ledger", {
      p_test_id: test.id, p_developer_id: user.id, p_tip_amount_pence: tipAmountPence,
      p_platform_fee_pence: platformFeePence,
      p_processing_fee_allowance_pence: processingFeeAllowancePence,
      p_total_amount_pence: totalAmountPence,
      p_currency: chargeCurrency,
      p_minimum_platform_retained_minor: marginQuote.minimumRetainedMinor,
      p_minimum_margin_fx_rate: marginQuote.fxRate,
      p_minimum_margin_fx_source: marginQuote.fxSource,
      p_minimum_margin_fx_reference_date: marginQuote.fxReferenceDate,
      p_fee_rules_snapshot: feeSnapshot,
    });
    let insertedId: string | null = null;
    let insertedNewTip = false;
    if (!recoveredTip) {
      const inserted = await createLedger();
      insertedId = typeof inserted.data === "string" ? inserted.data : null;
      insertedNewTip = !inserted.error && Boolean(insertedId);
      if (inserted.error && inserted.error.code !== "23505") throw inserted.error;
    }

    for (let pass = 0; pass < 3; pass += 1) {
      let tip: Record<string, unknown> | null = null;
      if (insertedNewTip) {
        const id = insertedId!;
        tip = { id, tip_amount_pence: tipAmountPence, platform_fee_pence: platformFeePence,
          total_amount_pence: totalAmountPence, processing_fee_allowance_pence: processingFeeAllowancePence,
          application_fee_amount_pence: applicationFeeAmountPence,
          status: "pending", stripe_connected_account_id: connectedAccountId,
          stripe_checkout_session_id: null, stripe_checkout_expires_at: null,
          stripe_checkout_success_url: null, stripe_checkout_cancel_url: null,
          checkout_recovery_version: true, created_at: new Date().toISOString() };
        // The recovery RPC is the authoritative snapshot, including a concurrent request's stored values.
        const { data, error } = await admin.rpc("tester_tip_get_checkout_recovery_v2", {
          p_test_id: test.id, p_developer_id: user.id,
        });
        if (error) throw error;
        tip = Array.isArray(data) ? data[0] ?? tip : tip;
      } else {
        const { data, error } = await admin.rpc("tester_tip_get_checkout_recovery_v2", {
          p_test_id: test.id, p_developer_id: user.id,
        });
        if (error) throw error;
        tip = Array.isArray(data) ? data[0] ?? null : null;
      }
      if (!tip?.id) return reply(409, { error: "A tip has already been sent or is being paid for this feedback." });
      if (["paid", "refunded", "partially_refunded", "disputed"].includes(String(tip.status))) {
        return reply(409, { error: "A tip has already been sent for this feedback." });
      }

      const tipId = String(tip.id);
      const tipAccountId = typeof tip.stripe_connected_account_id === "string"
        ? tip.stripe_connected_account_id : connectedAccountId;
      if (tip.stripe_checkout_session_id) {
        const sessionId = String(tip.stripe_checkout_session_id);
        const session = await stripeV1Get(`checkout/sessions/${encodeURIComponent(sessionId)}`, tipAccountId);
        if (session.status === "open" && typeof session.url === "string") {
          if (await pauseState()) return reply(503, { error: "Tester tipping is paused. No checkout link was issued." });
          return reply(200, { url: session.url, breakdown: {
            tipAmountPence: tip.tip_amount_pence, platformFeePence: tip.platform_fee_pence,
            processingFeeAllowancePence: tip.processing_fee_allowance_pence,
            totalChargePence: tip.total_amount_pence,
          } });
        }
        if (session.status === "complete" && session.payment_status === "paid") {
          const paymentIntent = session.payment_intent;
          const paymentIntentId = typeof paymentIntent === "string" ? paymentIntent
            : paymentIntent && typeof paymentIntent === "object" && "id" in paymentIntent
              ? String(paymentIntent.id) : null;
          const { error } = await admin.rpc("tester_tip_mark_paid", {
            p_tip_id: tipId, p_session_id: sessionId, p_payment_intent_id: paymentIntentId,
          });
          if (error) throw error;
          return reply(409, { error: "This tip has already been paid." });
        }
        if (session.status !== "expired") return reply(409, { error: "The existing tip payment is still being resolved." });
        const { error } = await admin.rpc("tester_tip_mark_expired", {
          p_tip_id: tipId, p_session_id: sessionId, p_connected_account_id: tipAccountId,
        });
        if (error) throw error;
        const retried = await createLedger();
        insertedNewTip = !retried.error && Boolean(retried.data);
        if (retried.error && retried.error.code !== "23505") throw retried.error;
        continue;
      }

      const recoveryVersion = tip.checkout_recovery_version === true;
      const expiresAt = typeof tip.stripe_checkout_expires_at === "string"
        ? new Date(tip.stripe_checkout_expires_at) : null;
      const legacySafeExpiry = new Date(new Date(String(tip.created_at)).getTime() + 25 * 60 * 60 * 1000);
      const safeExpiry = expiresAt ?? legacySafeExpiry;
      if (!recoveryVersion && !insertedNewTip && Date.now() <= safeExpiry.getTime() + 5 * 60 * 1000) {
        return reply(409, { error: "An earlier checkout is still being reconciled. Try again after it expires." });
      }
      if (expiresAt && Date.now() > expiresAt.getTime()) {
        if (Date.now() <= expiresAt.getTime() + 5 * 60 * 1000) {
          return reply(409, { error: "Checkout expiration is being confirmed. Please try again shortly." });
        }
        const { error } = await admin.rpc("tester_tip_mark_no_session_expired", { p_tip_id: tipId });
        if (error) throw error;
        const retried = await createLedger();
        insertedNewTip = !retried.error && Boolean(retried.data);
        if (retried.error && retried.error.code !== "23505") throw retried.error;
        continue;
      }
      if (!expiresAt && !recoveryVersion && Date.now() > safeExpiry.getTime() + 5 * 60 * 1000) {
        const { error } = await admin.rpc("tester_tip_mark_no_session_expired", { p_tip_id: tipId });
        if (error) throw error;
        const retried = await createLedger();
        insertedNewTip = !retried.error && Boolean(retried.data);
        if (retried.error && retried.error.code !== "23505") throw retried.error;
        continue;
      }

      const { error: chargeDetailsError } = await admin.rpc("tester_tip_set_charge_details", {
        p_tip_id: tipId, p_stripe_account_id: tipAccountId,
      });
      if (chargeDetailsError) {
        if (insertedNewTip) await admin.rpc("tester_tip_mark_unpayable", { p_tip_id: tipId });
        throw chargeDetailsError;
      }
      const candidateExpiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
      const { data: preparedRows, error: prepareError } = await admin.rpc("tester_tip_prepare_checkout", {
        p_tip_id: tipId, p_stripe_account_id: tipAccountId, p_expires_at: candidateExpiry,
        p_success_url: successUrl.toString(), p_cancel_url: cancelUrl.toString(),
      });
      if (prepareError) throw prepareError;
      const prepared = Array.isArray(preparedRows) ? preparedRows[0] : null;
      if (!prepared?.stripe_checkout_expires_at || !prepared.stripe_checkout_success_url || !prepared.stripe_checkout_cancel_url) {
        throw new Error("Checkout recovery parameters were not saved.");
      }

      let createdSessionId: string | null = null;
      try {
        const session = await stripePostForm("checkout/sessions", {
          mode: "payment",
          "allowed_payment_method_types[0]": "card",
          "line_items[0][price_data][currency]": chargeCurrency,
          "line_items[0][price_data][unit_amount]": String(tip.tip_amount_pence),
          "line_items[0][price_data][product_data][name]": "Tester reward",
          "line_items[0][price_data][product_data][description]": "The tester receives this full amount.",
          "line_items[0][quantity]": "1",
          "line_items[1][price_data][currency]": chargeCurrency,
          "line_items[1][price_data][unit_amount]": String(tip.platform_fee_pence),
          "line_items[1][price_data][product_data][name]": "Playtested fee",
          "line_items[1][quantity]": "1",
          ...(Number(tip.processing_fee_allowance_pence) > 0 ? {
            "line_items[2][price_data][currency]": chargeCurrency,
            "line_items[2][price_data][unit_amount]": String(tip.processing_fee_allowance_pence),
            "line_items[2][price_data][product_data][name]": "Estimated Stripe processing and FX",
            "line_items[2][price_data][product_data][description]": "Estimated Stripe processing and currency-conversion costs. The tester receives the full tip; unused allowance is returned to the developer.",
            "line_items[2][quantity]": "1",
          } : {}),
          "payment_intent_data[application_fee_amount]": String(tip.application_fee_amount_pence),
          "payment_intent_data[metadata][tester_tip_id]": tipId,
          "metadata[tester_tip_id]": tipId,
          "metadata[tip_amount_pence]": String(tip.tip_amount_pence),
          "metadata[platform_fee_pence]": String(tip.platform_fee_pence),
          "metadata[processing_fee_allowance_pence]": String(tip.processing_fee_allowance_pence),
          "metadata[application_fee_amount_pence]": String(tip.application_fee_amount_pence),
          client_reference_id: tipId,
          expires_at: String(Math.floor(new Date(prepared.stripe_checkout_expires_at).getTime() / 1000)),
          success_url: prepared.stripe_checkout_success_url,
          cancel_url: prepared.stripe_checkout_cancel_url,
        }, `playtested-tip-checkout-${tipId}`, tipAccountId);
        if (typeof session.url !== "string" || typeof session.id !== "string") {
          throw new Error("Stripe did not return a checkout URL.");
        }
        createdSessionId = session.id;
        const { error: updateError } = await admin.rpc("tester_tip_update_checkout", {
          p_tip_id: tipId, p_session_id: session.id, p_status: "checkout_created",
        });
        if (updateError) throw updateError;
        // An idempotent replay may return a Session whose response was cached
        // hours ago. Check canonical Stripe state before returning any URL.
        const canonicalSession = await stripeV1Get(
          `checkout/sessions/${encodeURIComponent(session.id)}`, tipAccountId,
        );
        if (canonicalSession.status === "expired") {
          const { error } = await admin.rpc("tester_tip_mark_expired", {
            p_tip_id: tipId, p_session_id: session.id, p_connected_account_id: tipAccountId,
          });
          if (error) throw error;
          const retried = await createLedger();
          insertedNewTip = !retried.error && Boolean(retried.data);
          if (retried.error && retried.error.code !== "23505") throw retried.error;
          continue;
        }
        if (canonicalSession.status === "complete" && canonicalSession.payment_status === "paid") {
          const paymentIntent = canonicalSession.payment_intent;
          const paymentIntentId = typeof paymentIntent === "string" ? paymentIntent
            : paymentIntent && typeof paymentIntent === "object" && "id" in paymentIntent
              ? String(paymentIntent.id) : null;
          const { error } = await admin.rpc("tester_tip_mark_paid", {
            p_tip_id: tipId, p_session_id: session.id, p_payment_intent_id: paymentIntentId,
          });
          if (error) throw error;
          return reply(409, { error: "This tip has already been paid." });
        }
        if (canonicalSession.status !== "open" || typeof canonicalSession.url !== "string") {
          return reply(409, { error: "The Checkout Session is being reconciled. Retry shortly." });
        }
        const { data: latestPauseRows, error: latestPauseError } = await admin.rpc("admin_get_tester_tipping_pause_state");
        if (latestPauseError || !latestPauseRows?.[0]) {
          throw new Error("Tipping status could not be confirmed. The checkout link was not returned.");
        }
        if (latestPauseRows[0].is_paused === true) {
          try {
            await stripePostForm(`checkout/sessions/${encodeURIComponent(session.id)}/expire`, {},
              `playtested-tip-pause-race-expire-${session.id}`, tipAccountId);
            await admin.rpc("tester_tip_mark_expired", {
              p_tip_id: tipId, p_session_id: session.id, p_connected_account_id: tipAccountId,
            });
          } catch { /* Admin pause sweep retains and retries unresolved Sessions. */ }
          return reply(503, { error: "Tester tipping was paused while checkout was starting. No payment link was issued." });
        }
        return reply(200, { url: canonicalSession.url, breakdown: {
          tipAmountPence: tip.tip_amount_pence, platformFeePence: tip.platform_fee_pence,
          processingFeeAllowancePence: tip.processing_fee_allowance_pence,
          totalChargePence: tip.total_amount_pence,
        } });
      } catch (error) {
        if (createdSessionId) {
          // Only release after Stripe confirms expiration. Otherwise keep the
          // exact Session ID in the ledger for the next reconciliation attempt.
          try {
            await stripePostForm(`checkout/sessions/${encodeURIComponent(createdSessionId)}/expire`, {},
              `playtested-tip-checkout-error-expire-${createdSessionId}`, tipAccountId);
            await admin.rpc("tester_tip_mark_expired", {
              p_tip_id: tipId, p_session_id: createdSessionId, p_connected_account_id: tipAccountId,
            });
          } catch {
            await admin.rpc("tester_tip_update_checkout", {
              p_tip_id: tipId, p_session_id: createdSessionId, p_status: "checkout_created",
            });
          }
        }
        // No Session ID means the request outcome is ambiguous. Keep this row
        // locked and replay identical stored parameters with the same key.
        throw error;
      }
    }
    return reply(409, { error: "Checkout is being recovered. Please retry shortly." });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to start checkout.";
    return reply(502, { error: message });
  }
}
