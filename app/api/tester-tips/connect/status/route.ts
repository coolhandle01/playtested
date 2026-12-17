import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { createAdminClient, stripeV1Get, stripeV2Get } from "@/lib/tester-tips/server";
import { testerTipNotificationsEnabled } from "@/lib/tester-tips/notifications-enabled.mjs";
import { getTesterTipChargeCurrency } from "@/lib/tester-tips/currency.mjs";
import { loadTesterTipSettlementCurrency } from "@/lib/tester-tips/settlement-currency";

export async function GET() {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return NextResponse.json({ error: "Please sign in." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });

  try {
    const admin = createAdminClient();
    const { data: savedRows, error: lookupError } = await admin.rpc("tester_tip_get_merchant_account", {
      p_tester_id: user.id,
    });
    if (lookupError) throw lookupError;
    const saved = savedRows?.[0];
    if (!saved?.merchant_stripe_account_id) {
      const { data: legacyData, error: legacyError } = await admin.rpc("tester_tip_has_legacy_express_account", {
        p_tester_id: user.id,
      });
      if (legacyError) throw legacyError;
      const hasLegacyExpressAccount = legacyData === true ||
        legacyData?.[0]?.has_legacy_express_account === true;
      return NextResponse.json({
        connected: false,
        hasLegacyExpressAccount,
      }, { headers: { "Cache-Control": "private, no-store" } });
    }

    const account = await stripeV2Get(`core/accounts/${encodeURIComponent(saved.merchant_stripe_account_id)}`, [
      "configuration.merchant", "requirements", "identity", "defaults",
    ]);
    const capabilities = account.configuration?.merchant?.capabilities;
    const cardPaymentsStatus = typeof capabilities?.card_payments?.status === "string"
      ? capabilities.card_payments.status : "pending";
    // Accounts v2 provisions the Merchant Stripe Balance Payouts capability
    // alongside card payments. Require it to be active as well: accepting a
    // charge is not enough if Stripe cannot pay the tester out to their bank.
    const stripeBalancePayoutsStatus = typeof capabilities?.stripe_balance?.payouts?.status === "string"
      ? capabilities.stripe_balance.payouts.status : "pending";
    // Merchant direct-charge readiness also requires Stripe-managed fee
    // collection and Stripe-owned negative-balance liability.
    const defaults = account.defaults as Record<string, unknown> | undefined;
    const responsibilities = defaults?.responsibilities as Record<string, unknown> | undefined;
    const feesCollector = responsibilities?.fees_collector;
    const lossesCollector = responsibilities?.losses_collector;
    const dashboard = account.dashboard;
    const stripePricingModelReady =
      feesCollector === "stripe" && lossesCollector === "stripe" && dashboard === "full";
    const ready = cardPaymentsStatus === "active" &&
      stripeBalancePayoutsStatus === "active" && stripePricingModelReady;
    const payoutCountry = typeof account.identity?.country === "string"
      ? account.identity.country.toUpperCase() : "";
    const expectedChargeCurrency = getTesterTipChargeCurrency(payoutCountry);
    let settlementCurrency: string | null = null;
    let tipCurrencySupported = false;
    if (expectedChargeCurrency) {
      try {
        const settlement = await loadTesterTipSettlementCurrency(
          saved.merchant_stripe_account_id, stripeV1Get, expectedChargeCurrency,
        );
        settlementCurrency = settlement.settlementCurrency;
        tipCurrencySupported = settlementCurrency === expectedChargeCurrency &&
          settlement.currencyConversionRequired === false;
      } catch {
        // Incomplete or multi-currency bank-account evidence must keep the
        // tester ineligible until Stripe's exact settlement route is verified.
        tipCurrencySupported = false;
      }
    }
    const canReceiveTips = ready && tipCurrencySupported;
    const rawStatus = cardPaymentsStatus === "restricted" ? "restricted"
      : cardPaymentsStatus === "inactive" ? "disabled"
      : canReceiveTips ? "active" : "pending";
    const status = rawStatus;
    const requirements = account.requirements ?? {};
    const due = Array.isArray(requirements.currently_due) ? requirements.currently_due : [];
    const { error: updateError } = await admin.rpc("tester_tip_update_merchant_account_status", {
      p_tester_id: user.id,
      p_status: status,
      p_details_submitted: due.length === 0,
      p_requirements_due: due,
    });
    if (updateError) throw updateError;

    // Notify developers who previously tried to tip this tester, but only
    // on the first observed transition into an active direct-charge-ready state.
    if (testerTipNotificationsEnabled() && status === "active" && saved.merchant_status !== "active") {
      const { error: notifyError } = await admin.rpc("notify_developers_tester_tip_payout_ready", {
        p_tester_id: user.id,
      });
      if (notifyError) throw notifyError;
    }

    return NextResponse.json({
      connected: true,
      country: typeof account.identity?.country === "string" ? account.identity.country.toUpperCase() : null,
      cardPaymentsActive: cardPaymentsStatus === "active",
      payoutsActive: stripeBalancePayoutsStatus === "active",
      stripeBalancePayoutsStatus,
      stripePricingModelReady,
      settlementCurrency,
      tipCurrencySupported,
      canReceiveTips,
      feeCollector: feesCollector ?? "unknown",
      lossesCollector: lossesCollector ?? "unknown",
      dashboard: dashboard ?? "unknown",
      ready,
      status,
      requirementsDue: due.length,
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Unable to check Stripe account status." }, { status: 502, headers: { "Cache-Control": "private, no-store" } });
  }
}
