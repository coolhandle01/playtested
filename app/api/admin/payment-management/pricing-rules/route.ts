import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-server";
import { createClient } from "@/lib/supabase-server";
import { createAdminClient } from "@/lib/tester-tips/server";
import { hasTrustedOrigin } from "@/lib/request-origin";
import { getTesterTipChargeCurrency } from "@/lib/tester-tips/currency.mjs";

const headers = { "Cache-Control": "private, no-store" };
const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const MAX_DATABASE_INTEGER = 2147483647;

const integerField = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function isDatedVerificationReference(value: string) {
  const match = /^(ACCOUNT_VERIFIED|STRIPE_SUPPORT_CASE):(\d{4}-\d{2}-\d{2}):(.+)$/.exec(value);
  if (!match) return false;
  const date = new Date(`${match[2]}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) &&
    date.toISOString().slice(0, 10) === match[2] &&
    date.getTime() <= Date.now() &&
    match[3].trim().length >= 3;
}

export async function POST(request: Request) {
  if (!hasTrustedOrigin(request)) {
    return reply(403, { error: "Request origin could not be verified." });
  }
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return reply(415, { error: "Expected JSON." });
  }
  if (Number(request.headers.get("content-length") ?? 0) > 4096) {
    return reply(413, { error: "Request too large." });
  }

  const gate = await requireAdmin();
  if (gate.status !== 200) {
    return reply(gate.status, { error: "Administrator access required." });
  }

  let body: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 4096) return reply(413, { error: "Request too large." });
    body = JSON.parse(raw);
  } catch {
    return reply(400, { error: "Invalid JSON request." });
  }
  if (!isRecord(body)) return reply(400, { error: "A pricing rule object is required." });

  const payoutCountry = typeof body.payoutCountry === "string"
    ? body.payoutCountry.trim().toUpperCase() : "";
  const chargeCurrency = typeof body.chargeCurrency === "string"
    ? body.chargeCurrency.trim().toLowerCase() : "";
  const settlementCurrency = typeof body.settlementCurrency === "string"
    ? body.settlementCurrency.trim().toLowerCase() : "";
  const cardOrigin = typeof body.cardOrigin === "string"
    ? body.cardOrigin.trim().toLowerCase() : "";
  const enabled = body.enabled === true;
  const processingRateBps = body.processingRateBps;
  const processingFixedMinor = body.processingFixedMinor;
  const fxRateBps = body.fxRateBps;
  const fxFixedMinor = body.fxFixedMinor;
  const verificationReference = typeof body.verificationReference === "string"
    ? body.verificationReference.trim() : "";
  const verificationNotes = typeof body.verificationNotes === "string"
    ? body.verificationNotes.trim().slice(0, 2000) : "";

  const expectedCurrency = getTesterTipChargeCurrency(payoutCountry);
  if (!expectedCurrency || chargeCurrency !== expectedCurrency) {
    return reply(400, {
      error: "The charge currency must match the supported local currency for the selected payout country.",
    });
  }
  if (settlementCurrency !== chargeCurrency) {
    return reply(400, {
      error: "Automatic tip reconciliation currently requires the tester's settlement currency to match the charge currency.",
    });
  }
  if (!["domestic", "eea", "uk", "international", "unknown"].includes(cardOrigin)) {
    return reply(400, { error: "Choose a supported card-origin pricing group." });
  }
  if (![processingRateBps, processingFixedMinor, fxRateBps, fxFixedMinor].every(integerField) ||
      Number(processingRateBps) > 10000 || Number(fxRateBps) > 10000 ||
      Number(processingRateBps) + Number(fxRateBps) >= 10000 ||
      Number(processingFixedMinor) > MAX_DATABASE_INTEGER ||
      Number(fxFixedMinor) > MAX_DATABASE_INTEGER) {
    return reply(400, { error: "Processing and FX rates or fixed amounts are outside the supported range." });
  }
  if (enabled && (!isDatedVerificationReference(verificationReference) || verificationNotes.length < 10)) {
    return reply(400, {
      error: "A dated Stripe account/support verification reference and explanatory notes are required before a rule can be enabled.",
    });
  }
  if (verificationReference && !isDatedVerificationReference(verificationReference)) {
    return reply(400, { error: "Verification reference must use ACCOUNT_VERIFIED:YYYY-MM-DD:... or STRIPE_SUPPORT_CASE:YYYY-MM-DD:... ." });
  }

  try {
    const sessionClient = await createClient();
    const { data: { user }, error: userError } = await sessionClient.auth.getUser();
    if (userError || !user) return reply(401, { error: "Please sign in again." });

    const admin = createAdminClient();
    const now = new Date().toISOString();
    const { data, error } = await admin.schema("playtested_studios")
      .from("tester_tip_processing_allowance_rules")
      .upsert({
        payout_country: payoutCountry,
        charge_currency: chargeCurrency,
        settlement_currency: settlementCurrency,
        card_origin: cardOrigin,
        processing_rate_bps: Number(processingRateBps),
        processing_fixed_pence: Number(processingFixedMinor),
        fx_rate_bps: Number(fxRateBps),
        fx_fixed_pence: Number(fxFixedMinor),
        enabled,
        verification_reference: verificationReference || null,
        verification_notes: verificationNotes || null,
        updated_by: user.id,
        updated_at: now,
      }, {
        onConflict: "payout_country,charge_currency,settlement_currency,card_origin",
      })
      .select("id,payout_country,charge_currency,settlement_currency,card_origin,processing_rate_bps,processing_fixed_pence,fx_rate_bps,fx_fixed_pence,enabled,verification_reference,verification_notes,updated_at")
      .single();

    if (error || !data) {
      return reply(503, { error: "The processing-pricing rule could not be saved.", detail: error?.message ?? "No rule was returned." });
    }
    return reply(200, {
      rule: {
        id: data.id,
        payoutCountry: data.payout_country,
        chargeCurrency: data.charge_currency,
        settlementCurrency: data.settlement_currency,
        cardOrigin: data.card_origin,
        processingRateBps: data.processing_rate_bps,
        processingFixedMinor: data.processing_fixed_pence,
        fxRateBps: data.fx_rate_bps,
        fxFixedMinor: data.fx_fixed_pence,
        enabled: data.enabled,
        verificationReference: data.verification_reference,
        verificationNotes: data.verification_notes,
        updatedAt: data.updated_at,
      },
    });
  } catch {
    return reply(503, { error: "The processing-pricing rule could not be saved." });
  }
}
