import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-server";
import { createAdminClient, stripeV1Get } from "@/lib/tester-tips/server";

type JsonRecord = Record<string, unknown>;
const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const safeInteger = (value: unknown): number | null => typeof value === "number" && Number.isSafeInteger(value) ? value : null;
const stripeId = (value: unknown): string | null =>
  typeof value === "string" ? value : isRecord(value) && typeof value.id === "string" ? value.id : null;
async function listPlatformFxFeeTransactions(chargeId: string) {
  const transactions: JsonRecord[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams({ source: chargeId, type: "stripe_fx_fee", limit: "100" });
    if (startingAfter) query.set("starting_after", startingAfter);
    const result = await stripeV1Get(`balance_transactions?${query.toString()}`);
    const rows = Array.isArray(result.data) ? result.data.filter(isRecord) : [];
    transactions.push(...rows);
    if (result.has_more !== true || rows.length === 0) return transactions;
    const lastId = rows[rows.length - 1].id;
    if (typeof lastId !== "string" || lastId === startingAfter) {
      throw new Error("Stripe FX-fee transaction pagination could not advance.");
    }
    startingAfter = lastId;
  }
  throw new Error("Stripe FX-fee transaction history exceeded the reconciliation limit.");
}

const reply = (status: number, body: JsonRecord) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request) {
  const { status } = await requireAdmin();
  if (status !== 200) return reply(status, { error: "Administrator access required." });

  const tipId = new URL(request.url).searchParams.get("tipId") ?? "";
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(tipId)) {
    return reply(400, { error: "A valid tester-tip ID is required." });
  }

  try {
    const admin = createAdminClient();
    const { data: tip, error } = await admin.schema("playtested_studios").from("tester_tips")
      .select("id,status,stripe_payment_intent_id,stripe_charge_id,total_amount_pence,application_fee_amount_pence")
      .eq("id", tipId)
      .maybeSingle();
    if (error) throw error;
    if (!tip) return reply(404, { error: "Tester-tip record was not found." });
    if (!["paid", "refunded", "partially_refunded", "disputed"].includes(String(tip.status))) {
      return reply(409, { error: "Stripe evidence is available only for a settled tip." });
    }
    const paymentIntentId = typeof tip.stripe_payment_intent_id === "string" ? tip.stripe_payment_intent_id : null;
    if (!paymentIntentId) return reply(409, { error: "This tip has no stored Stripe PaymentIntent reference." });

    // Historical destination charges were created on the platform account.
    // Retrieve them without a Stripe-Account header; this endpoint is read-only.
    const secret = process.env.STRIPE_SECRET_KEY ?? "";
    const expectedLiveMode = secret.startsWith("sk_live_") ? true : secret.startsWith("sk_test_") ? false : null;
    if (expectedLiveMode === null) throw new Error("Stripe API key mode could not be verified.");
    const intent = await stripeV1Get(`payment_intents/${encodeURIComponent(paymentIntentId)}`);
    if (intent.livemode !== expectedLiveMode) {
      return reply(409, { error: "The Stripe PaymentIntent mode does not match the configured Stripe API key." });
    }
    const metadata = isRecord(intent.metadata) ? intent.metadata : {};
    if (metadata.tester_tip_id !== tipId) {
      return reply(409, { error: "The Stripe PaymentIntent metadata does not match this tester-tip record." });
    }
    const expectedChargeAmount = safeInteger(tip.total_amount_pence);
    const expectedApplicationFee = safeInteger(tip.application_fee_amount_pence);
    if (expectedChargeAmount === null || expectedApplicationFee === null ||
        safeInteger(intent.amount) !== expectedChargeAmount || intent.currency !== "gbp") {
      return reply(409, { error: "The Stripe PaymentIntent amount or currency does not match the historical GBP tip ledger." });
    }
    const latestChargeId = stripeId(intent.latest_charge) ?? tip.stripe_charge_id;
    if (!latestChargeId) return reply(409, { error: "Stripe has not exposed a Charge for this PaymentIntent yet." });

    const charge = await stripeV1Get(`charges/${encodeURIComponent(latestChargeId)}`);
    if (charge.livemode !== expectedLiveMode) {
      return reply(409, { error: "The Stripe Charge mode does not match the configured Stripe API key." });
    }
    if (stripeId(charge.payment_intent) !== paymentIntentId ||
        safeInteger(charge.amount) !== expectedChargeAmount || charge.currency !== "gbp") {
      return reply(409, { error: "The Stripe Charge does not match the historical GBP tip ledger." });
    }
    const destination = isRecord(intent.transfer_data) ? stripeId(intent.transfer_data.destination) : null;
    const transferId = stripeId(charge.transfer);
    if (!destination && !transferId) {
      return reply(409, { error: "This is not a platform destination charge. Connected-account charges require a separate evidence lookup." });
    }
    const balanceTransactionId = stripeId(charge.balance_transaction);
    if (!balanceTransactionId) return reply(409, { error: "The Stripe Charge has no BalanceTransaction yet." });
    const balance = await stripeV1Get(`balance_transactions/${encodeURIComponent(balanceTransactionId)}`);
    const fxFeeTransactions = await listPlatformFxFeeTransactions(latestChargeId);

    const applicationFeeId = stripeId(charge.application_fee);
    const applicationFee = applicationFeeId
      ? await stripeV1Get(`application_fees/${encodeURIComponent(applicationFeeId)}`)
      : null;
    const feeDetails = Array.isArray(balance.fee_details) ? balance.fee_details.filter(isRecord) : [];
    if (!applicationFee || safeInteger(applicationFee.amount) !== expectedApplicationFee ||
        applicationFee.currency !== "gbp") {
      return reply(409, { error: "The Stripe application fee does not match the historical GBP tip ledger." });
    }

    return reply(200, {
      readOnly: true,
      accountFlow: destination || transferId ? "platform_destination_charge" : "platform_charge",
      paymentIntent: {
        id: paymentIntentId,
        status: typeof intent.status === "string" ? intent.status : null,
        amount: safeInteger(intent.amount),
        currency: typeof intent.currency === "string" ? intent.currency.toLowerCase() : null,
      },
      charge: {
        id: latestChargeId,
        amount: safeInteger(charge.amount),
        amountRefunded: safeInteger(charge.amount_refunded),
        currency: typeof charge.currency === "string" ? charge.currency.toLowerCase() : null,
        balanceTransactionId,
        destinationAccountId: destination,
        transferId,
      },
      fxFeeTransactions: fxFeeTransactions.map(item => ({
        id: typeof item.id === "string" ? item.id : null,
        amount: safeInteger(item.amount),
        fee: safeInteger(item.fee),
        net: safeInteger(item.net),
        currency: typeof item.currency === "string" ? item.currency.toLowerCase() : null,
        exchangeRate: typeof item.exchange_rate === "number" ? item.exchange_rate : null,
        feeDetails: Array.isArray(item.fee_details) ? item.fee_details.filter(isRecord).map(detail => ({
          type: typeof detail.type === "string" ? detail.type : null,
          amount: safeInteger(detail.amount),
          currency: typeof detail.currency === "string" ? detail.currency.toLowerCase() : null,
          description: typeof detail.description === "string" ? detail.description : null,
        })) : [],
      })),
      balanceTransaction: {
        id: balanceTransactionId,
        amount: safeInteger(balance.amount),
        fee: safeInteger(balance.fee),
        net: safeInteger(balance.net),
        currency: typeof balance.currency === "string" ? balance.currency.toLowerCase() : null,
        exchangeRate: typeof balance.exchange_rate === "number" ? balance.exchange_rate : null,
        feeDetails: feeDetails.map(item => ({
          type: typeof item.type === "string" ? item.type : null,
          amount: safeInteger(item.amount),
          currency: typeof item.currency === "string" ? item.currency.toLowerCase() : null,
          description: typeof item.description === "string" ? item.description : null,
        })),
      },
      applicationFee: applicationFee ? {
        id: applicationFeeId,
        amount: safeInteger(applicationFee.amount),
        amountRefunded: safeInteger(applicationFee.amount_refunded),
        currency: typeof applicationFee.currency === "string" ? applicationFee.currency.toLowerCase() : null,
        balanceTransactionId: stripeId(applicationFee.balance_transaction),
      } : null,
    });
  } catch {
    return reply(503, { error: "Stripe evidence could not be retrieved. Check the Stripe API connection and payment references." });
  }
}
