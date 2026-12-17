import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-server";
import { createAdminClient } from "@/lib/tester-tips/server";

const headers = { "Cache-Control": "private, no-store" };
const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers });

const pence = (value: unknown) => {
  const amount = Number(value ?? 0);
  return Number.isSafeInteger(amount) && amount >= 0 ? amount : 0;
};

const signedMinor = (value: unknown) => {
  const amount = Number(value ?? 0);
  return Number.isSafeInteger(amount) ? amount : 0;
};

export async function GET() {
  const { status } = await requireAdmin();
  if (status !== 200) return reply(status, { error: "Administrator access required." });

  try {
    const admin = createAdminClient();
    const [tipsResult, rulesResult, accountsResult] = await Promise.all([
      admin.schema("playtested_studios").from("tester_tips")
        .select("id,status,created_at,currency,tip_amount_pence,platform_fee_pence,processing_fee_allowance_pence,application_fee_amount_pence,actual_processing_fee_pence,actual_fx_fee_pence,stripe_processing_fee_refund_pence,processing_fee_shortfall_pence,processing_fee_reconciliation_status,processing_tester_refund_status,processing_developer_refund_status,processing_application_fee_offset_status,standard_managed_tip,platform_fee_balance_transaction_id,platform_fee_settlement_status,platform_fee_net_gbp_minor,stripe_card_country,stripe_card_country_recorded_at,stripe_payment_intent_id,stripe_charge_id")
        .order("created_at", { ascending: false })
        .limit(5000),
      admin.schema("playtested_studios").from("tester_tip_processing_allowance_rules")
        .select("id,payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,processing_fixed_pence,fx_rate_bps,fx_fixed_pence,enabled,verification_reference,verification_notes,updated_at")
        .order("payout_country", { ascending: true })
        .order("card_origin", { ascending: true }),
      admin.schema("playtested_studios").from("tester_stripe_accounts")
        .select("tester_id,merchant_stripe_account_id,standard_merchant_stripe_account_id,standard_merchant_status"),
    ]);

    if (tipsResult.error) throw tipsResult.error;
    if (rulesResult.error) throw rulesResult.error;
    if (accountsResult.error) throw accountsResult.error;

    const tips = tipsResult.data ?? [];
    const accounts = accountsResult.data ?? [];
    const legacyAccounts = accounts.filter(row => Boolean(row.merchant_stripe_account_id));
    const standardActiveAccounts = accounts.filter(row => row.standard_merchant_status === "active" && Boolean(row.standard_merchant_stripe_account_id));
    const standardPendingAccounts = accounts.filter(row => Boolean(row.standard_merchant_stripe_account_id) && row.standard_merchant_status !== "active");
    const legacyAwaitingMigration = legacyAccounts.filter(row => !row.standard_merchant_stripe_account_id || row.standard_merchant_status !== "active");
    const settled = tips.filter(row => ["paid", "refunded", "partially_refunded", "disputed"].includes(row.status));
    const currencyGroups = new Map<string, typeof settled>();
    for (const row of settled) {
      const currency = typeof row.currency === "string" && /^[a-z]{3}$/i.test(row.currency)
        ? row.currency.toLowerCase() : "gbp";
      const group = currencyGroups.get(currency) ?? [];
      group.push(row);
      currencyGroups.set(currency, group);
    }
    const sum = (rows: typeof settled, field: string) =>
      rows.reduce((total, row) => total + pence((row as Record<string, unknown>)[field]), 0);
    const currencyTotals = [...currencyGroups.entries()].sort(([left], [right]) => left.localeCompare(right))
      .map(([currency, rows]) => {
        const actualKnown = rows.filter(row => row.actual_processing_fee_pence !== null);
        return {
          currency,
          settledTips: rows.length,
          tipRewardsMinor: sum(rows, "tip_amount_pence"),
          platformFeesMinor: sum(rows, "platform_fee_pence"),
          processingContributionsMinor: sum(rows, "processing_fee_allowance_pence"),
          actualProcessingFeesMinor: sum(actualKnown, "actual_processing_fee_pence"),
          actualFxFeesMinor: sum(actualKnown, "actual_fx_fee_pence"),
          actualTotalStripeFeesMinor: sum(actualKnown, "actual_processing_fee_pence") + sum(actualKnown, "actual_fx_fee_pence"),
          testerReimbursementsMinor: sum(rows, "stripe_processing_fee_refund_pence"),
          processingShortfallsMinor: sum(rows, "processing_fee_shortfall_pence"),
          feeDataComplete: actualKnown.length === rows.length,
        };
      });
    const verifiedPlatformMarginTips = settled.filter(row =>
      row.standard_managed_tip === true &&
      row.platform_fee_settlement_status === "reconciled" &&
      row.platform_fee_net_gbp_minor !== null,
    );
    const verifiedPlatformMarginGbpMinor = verifiedPlatformMarginTips.reduce(
      (total, row) => total + signedMinor(row.platform_fee_net_gbp_minor), 0,
    );
    const pendingReconciliation = settled.filter(row =>
      row.standard_managed_tip === true && (
        row.stripe_charge_id === null ||
        row.actual_processing_fee_pence === null ||
        row.processing_fee_reconciliation_status !== "reconciled" ||
        row.processing_tester_refund_status !== "succeeded" &&
          row.processing_tester_refund_status !== "not_required" ||
        row.processing_developer_refund_status !== "succeeded" &&
          row.processing_developer_refund_status !== "not_required" ||
        row.processing_application_fee_offset_status !== "succeeded" &&
          row.processing_application_fee_offset_status !== "not_required" ||
        row.platform_fee_balance_transaction_id === null ||
        row.platform_fee_settlement_status !== "reconciled" ||
        row.platform_fee_net_gbp_minor === null ||
        Number(row.platform_fee_net_gbp_minor) < 100
      ),
    );

    return reply(200, {
      summary: {
        recordedTips: tips.length,
        settledTips: settled.length,
        pendingTips: tips.filter(row => row.status === "pending" || row.status === "checkout_created").length,
        unreconciledTips: pendingReconciliation.length,
        verifiedPlatformMarginGbpMinor,
        verifiedPlatformMarginTips: verifiedPlatformMarginTips.length,
        totalTesterAccounts: accounts.length,
        legacyAccounts: legacyAccounts.length,
        legacyAwaitingMigration: legacyAwaitingMigration.length,
        standardActiveAccounts: standardActiveAccounts.length,
        standardPendingAccounts: standardPendingAccounts.length,
        limited: tips.length === 5000,
      },
      currencyTotals,
      recent: tips.slice(0, 25).map(row => ({
        id: row.id,
        status: row.status,
        createdAt: row.created_at,
        currency: typeof row.currency === "string" && /^[a-z]{3}$/i.test(row.currency) ? row.currency.toLowerCase() : "gbp",
        cardIssuingCountry: row.stripe_card_country ?? null,
        cardIssuingCountryRecordedAt: row.stripe_card_country_recorded_at ?? null,
        stripePaymentIntentId: row.stripe_payment_intent_id ?? null,
        stripeChargeId: row.stripe_charge_id ?? null,
        tipAmountPence: pence(row.tip_amount_pence),
        platformFeePence: pence(row.platform_fee_pence),
        processingContributionPence: pence(row.processing_fee_allowance_pence),
        actualProcessingFeePence: row.actual_processing_fee_pence === null ? null : pence(row.actual_processing_fee_pence),
        actualFxFeePence: row.actual_processing_fee_pence === null ? null : pence(row.actual_fx_fee_pence),
        actualTotalStripeFeePence: row.actual_processing_fee_pence === null ? null
          : pence(row.actual_processing_fee_pence) + pence(row.actual_fx_fee_pence),
        testerReimbursementPence: pence(row.stripe_processing_fee_refund_pence),
        shortfallPence: pence(row.processing_fee_shortfall_pence),
        reconciliationStatus: row.processing_fee_reconciliation_status ?? "not_started",
      })),
      rules: (rulesResult.data ?? []).map(rule => ({
        id: rule.id,
        payoutCountry: rule.payout_country,
        chargeCurrency: rule.charge_currency,
        settlementCurrency: rule.settlement_currency,
        cardOrigin: rule.card_origin,
        processingRateBps: rule.processing_rate_bps,
        processingFixedPence: rule.processing_fixed_pence,
        fxRateBps: rule.fx_rate_bps,
        fxFixedPence: rule.fx_fixed_pence,
        enabled: rule.enabled,
        verified: /^(ACCOUNT_VERIFIED|STRIPE_SUPPORT_CASE):\d{4}-\d{2}-\d{2}:.+$/.test(String(rule.verification_reference ?? "").trim()),
        verificationReference: rule.verification_reference ?? null,
        verificationNotes: rule.verification_notes ?? null,
        updatedAt: rule.updated_at,
      })),
    });
  } catch {
    return reply(503, { error: "Payment management data could not be loaded. Check the payment ledger and pricing-rule migrations." });
  }
}
