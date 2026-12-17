import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import { createAdminClient, stripeV1Get } from "@/lib/tester-tips/server";

const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SESSION_ID = /^cs_(?:live|test)_[A-Za-z0-9]+$/;

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return reply(401, { error: "Please sign in to verify your payment." });

  const url = new URL(request.url);
  const sessionId = url.searchParams.get("session_id") ?? "";
  const gameLinkId = url.searchParams.get("game_link_id") ?? "";
  if (!SESSION_ID.test(sessionId) || !UUID.test(gameLinkId)) {
    return reply(400, { error: "The payment return details are invalid." });
  }

  try {
    const testMode = sessionId.startsWith("cs_test_");
    const admin = createAdminClient();
    let stripeSecretOverride: string | undefined;
    if (testMode) {
      const [{ data: profile, error: profileError }, { data: reciprocityData, error: reciprocityError }] = await Promise.all([
        admin.from("profiles").select("role").eq("id", user.id).maybeSingle(),
        supabase.rpc("get_my_developer_reciprocity_status"),
      ]);
      const status = Array.isArray(reciprocityData) ? reciprocityData[0] : reciprocityData;
      if (profileError || reciprocityError) {
        return reply(503, { error: "Your test checkout permissions could not be verified." });
      }
      if (profile?.role !== "admin" || status?.enabled !== true) {
        return reply(403, { error: "Only the enabled admin test account can verify a test-mode campaign checkout." });
      }
      stripeSecretOverride = process.env.STRIPE_RECIPROCITY_TEST_SECRET_KEY;
      if (!stripeSecretOverride?.startsWith("sk_test_")) {
        return reply(503, { error: "The dedicated Stripe test-mode key is not configured." });
      }
    } else if (!process.env.STRIPE_SECRET_KEY?.startsWith("sk_live_")) {
      return reply(503, { error: "Live Stripe verification is not configured." });
    }

    const session = await stripeV1Get(
      `checkout/sessions/${encodeURIComponent(sessionId)}`,
      undefined,
      stripeSecretOverride,
    );
    const metadata = asRecord(session.metadata);
    const metadataPaymentMode = typeof metadata.developer_reciprocity_payment_mode === "string"
      ? metadata.developer_reciprocity_payment_mode : "";
    const unlockId = typeof metadata.developer_reciprocity_unlock_id === "string"
      ? metadata.developer_reciprocity_unlock_id : "";
    const metadataUserId = typeof metadata.developer_user_id === "string"
      ? metadata.developer_user_id : "";
    const metadataGameLinkId = typeof metadata.game_link_id === "string"
      ? metadata.game_link_id : "";
    const paymentIntent = typeof session.payment_intent === "string"
      ? session.payment_intent
      : typeof asRecord(session.payment_intent).id === "string"
        ? asRecord(session.payment_intent).id as string : "";

    const amountMinor = typeof session.amount_total === "number" ? session.amount_total : Number.NaN;
    const currency = typeof session.currency === "string" ? session.currency.toLowerCase() : "";
    const metadataAmount = Number(metadata.amount_minor);
    const metadataCurrency = typeof metadata.currency === "string" ? metadata.currency.toLowerCase() : "";
    if (
      session.id !== sessionId ||
      (testMode && metadataPaymentMode !== "test") ||
      (!testMode && metadataPaymentMode === "test") ||
      session.status !== "complete" ||
      session.payment_status !== "paid" ||
      !Number.isSafeInteger(amountMinor) ||
      amountMinor <= 0 ||
      !["gbp", "eur", "usd", "cad"].includes(currency) ||
      metadataAmount !== amountMinor ||
      metadataCurrency !== currency ||
      metadataUserId !== user.id ||
      metadataGameLinkId !== gameLinkId ||
      !unlockId ||
      session.client_reference_id !== unlockId
    ) {
      return reply(409, { error: "Stripe has not confirmed the quoted payment for this account and game yet." });
    }

    const { data: link, error: linkError } = await admin
      .from("game_developer_links")
      .select("id")
      .eq("id", gameLinkId)
      .eq("developer_id", user.id)
      .maybeSingle();
    if (linkError) return reply(500, { error: "The selected game could not be verified." });
    if (!link) return reply(403, { error: "This payment return does not match a game in your developer account." });

    // A completed Stripe test session proves that the sandbox checkout works,
    // but it must never issue a production campaign credit.
    if (testMode) {
      return reply(200, {
        paid: true,
        amount_minor: amountMinor,
        currency,
        card_country_estimate: metadata.card_country_estimate ?? null,
        game_link_id: gameLinkId,
        payment_mode: "test",
        campaign_unlock_granted: false,
      });
    }

    const { data: completed, error: completeError } = await admin.rpc(
      "complete_developer_reciprocity_unlock_payment",
      {
        p_unlock_id: unlockId,
        p_session_id: sessionId,
        p_payment_intent_id: paymentIntent || "",
        p_amount_pence: amountMinor,
        p_currency: currency,
      },
    );
    if (completeError || completed !== true) {
      return reply(409, { error: "Payment was received, but the campaign unlock could not yet be confirmed. Refresh this page shortly." });
    }

    return reply(200, {
      paid: true,
      amount_minor: amountMinor,
      currency,
      card_country_estimate: metadata.card_country_estimate ?? null,
      game_link_id: gameLinkId,
      payment_mode: testMode ? "test" : "live",
    });
  } catch {
    return reply(502, { error: "Stripe could not confirm the payment return. Your payment has not been marked as a campaign unlock yet." });
  }
}
