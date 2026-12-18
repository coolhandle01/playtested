import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase-server";
import { createAdminClient, stripePostForm } from "@/lib/tester-tips/server";
import { hasTrustedOrigin } from "@/lib/request-origin";
import {
  DEVELOPER_RECIPROCITY_CARD_REGIONS,
  getDeveloperReciprocityUnlockPrice,
  type DeveloperReciprocityUnlockPrice,
} from "@/lib/developer-reciprocity/unlock-pricing";
import { canPurchaseReciprocityUnlock } from "@/lib/developer-reciprocity/eligibility.mjs";

const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export async function POST(request: Request) {
  if (!hasTrustedOrigin(request)) return reply(403, { error: "Request origin could not be verified." });
  const supabase = await createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user) return reply(401, { error: "Please sign in first." });

  try {
    const body = await request.json().catch(() => null);
    const gameLinkId = body && typeof body.gameLinkId === "string" ? body.gameLinkId : "";
    const cardCountryEstimate = body && typeof body.cardCountryEstimate === "string"
      ? body.cardCountryEstimate.trim().toUpperCase() : "";
    if (!UUID.test(gameLinkId)) return reply(400, { error: "Choose the game you want to continue testing." });
    if (!DEVELOPER_RECIPROCITY_CARD_REGIONS.some(region => region.code === cardCountryEstimate)) {
      return reply(400, { error: "Choose where your payment card was issued." });
    }

    const testMode = body?.testMode === true;
    const adminPreview = body?.adminPreview === true;
    if (testMode && adminPreview) return reply(400, { error: "Choose either sandbox testing or the live admin preview, not both." });
    const admin = createAdminClient();
    const [{ data: profile, error: profileError }, { data: reciprocityData, error: reciprocityError }] = await Promise.all([
      admin.from("profiles").select("role").eq("id", user.id).maybeSingle(),
      supabase.rpc("get_my_developer_reciprocity_status"),
    ]);
    if (profileError || reciprocityError) {
      return reply(503, { error: "Your checkout permissions could not be verified. No payment has been started." });
    }
    const reciprocityStatus = Array.isArray(reciprocityData) ? reciprocityData[0] : reciprocityData;
    const isEnabledAdminTestAccount = profile?.role === "admin" && reciprocityStatus?.enabled === true;
    if (testMode && !isEnabledAdminTestAccount) {
      return reply(403, { error: "The admin sandbox checkout is not available for this account. No payment has been started." });
    }
    if (adminPreview && !isEnabledAdminTestAccount) {
      return reply(403, { error: "The live checkout preview is restricted to enabled admin test accounts. No payment has been started." });
    }
    // Admins can complete a real campaign unlock through the same live route
    // as other developers. Sandbox sessions remain explicit and test-key-only.
    if (!testMode && reciprocityStatus?.enabled !== true) {
      return reply(403, { error: "Paid campaign unlocks are not enabled for this account yet. No payment has been started." });
    }
    if (!testMode && Number(reciprocityStatus?.published_campaigns_since_activation ?? 0) < 1) {
      return reply(409, { error: "Your first campaign after activation is free. Launch it before purchasing an additional campaign unlock." });
    }

    const stripeSecret = testMode
      ? process.env.STRIPE_RECIPROCITY_TEST_SECRET_KEY
      : process.env.STRIPE_SECRET_KEY;
    if (testMode ? !stripeSecret?.startsWith("sk_test_") : !stripeSecret?.startsWith("sk_live_")) {
      return reply(503, {
        error: testMode
          ? "The dedicated Stripe test-mode key is not configured. No payment has been started."
          : "Live Stripe Checkout is not configured for this account. No payment has been started.",
      });
    }
    const { data: link, error: linkError } = await admin
      .from("game_developer_links")
      .select("id, imported_game_id, approved_game_id, submission_id")
      .eq("id", gameLinkId)
      .eq("developer_id", user.id)
      .maybeSingle();
    if (linkError) return reply(500, { error: "The selected game could not be verified." });
    if (!link) return reply(404, { error: "That game is not linked to your developer account." });

    // Ordinary live purchases remain limited to campaigns the normal publish path accepts.
    // The live admin preview below is restricted to enabled admin test accounts and
    // skips only the listing/active-campaign checks needed to inspect Checkout.
    if (!testMode && !adminPreview) {
      const { data: eligibilityData, error: eligibilityError } = await supabase.rpc(
        "get_playtest_eligibility",
        {
          p_imported_game_id: link.imported_game_id,
          p_approved_game_id: link.approved_game_id,
          p_submission_id: link.submission_id,
        },
      );
      if (eligibilityError) {
        return reply(503, { error: "We could not confirm that this game can publish. No payment has been started." });
      }
      const eligibility = Array.isArray(eligibilityData) ? eligibilityData[0] : eligibilityData;
      if (!canPurchaseReciprocityUnlock(eligibility)) {
        const reason = typeof eligibility?.tester_hub_reason === "string"
          ? eligibility.tester_hub_reason
          : "This game is not currently eligible to publish a Tester Hub campaign.";
        return reply(409, { error: reason });
      }
    }

    // Real developers cannot pay while another linked game has an active campaign.
    // The enabled admin preview skips this operational guard so legacy test data
    // does not prevent inspection of the real Stripe Checkout page.
    if (!adminPreview) {
      const { data: linkedGames, error: linkedGamesError } = await admin
        .from("game_developer_links")
        .select("id, imported_game_id, approved_game_id, submission_id")
        .eq("developer_id", user.id);
      if (linkedGamesError) {
        return reply(503, { error: "We could not confirm your other campaign activity. No payment has been started." });
      }
      const { data: activeCampaigns, error: activeCampaignsError } = await admin
        .from("community_playtests")
        .select("studio_link_id, imported_game_id, approved_game_id, submission_id, status")
        .eq("developer_id", user.id)
        .in("status", ["open", "paused"]);
      if (activeCampaignsError) {
        return reply(503, { error: "We could not confirm your other campaign activity. No payment has been started." });
      }
      const hasOtherActiveCampaign = (activeCampaigns ?? []).some((campaign) =>
        (linkedGames ?? []).some((game) =>
          (campaign.studio_link_id && campaign.studio_link_id === game.id) ||
          (!campaign.studio_link_id && (
            (!!game.imported_game_id && campaign.imported_game_id === game.imported_game_id) ||
            (!!game.approved_game_id && campaign.approved_game_id === game.approved_game_id) ||
            (!!game.submission_id && campaign.submission_id === game.submission_id)
          ))
        )
      );
      if (hasOtherActiveCampaign) {
        return reply(409, { error: "Close your other active playtest before paying for another campaign unlock. No payment has been started." });
      }
  
  
    }

    const origin = request.headers.get("origin");
    if (!origin) return reply(400, { error: "Checkout origin is missing." });

    let price: DeveloperReciprocityUnlockPrice;
    try {
      price = await getDeveloperReciprocityUnlockPrice(cardCountryEstimate);
    } catch {
      return reply(503, { error: "The current exchange-rate quote is unavailable. No payment has been started; try again shortly." });
    }

    // Admin test sessions use an ephemeral reference only. They must never
    // create a production unlock-payment row or a campaign credit.
    let unlockId: string;
    if (testMode) {
      unlockId = randomUUID();
    } else {
      const { data: createdUnlockId, error: createError } = await admin.rpc(
        "create_developer_reciprocity_unlock_payment",
        {
          p_user_id: user.id,
          p_amount_pence: price.amountMinor,
          p_currency: price.currency,
          p_card_country_estimate: price.cardCountryEstimate,
          p_fx_rate: price.fxRate,
          p_fx_source: price.fxSource,
          p_fx_reference_date: price.fxReferenceDate,
        },
      );
      if (createError || typeof createdUnlockId !== "string") {
        const message = createError?.message ?? "Could not prepare the campaign unlock.";
        const safeMessage = message.includes("available campaign unlock")
          ? "You already have an available campaign unlock."
          : message.includes("first campaign")
            ? "Your first campaign after activation is free."
            : message.includes("not enabled")
              ? "Paid campaign unlocks are not enabled for this account yet."
              : "A campaign unlock could not be started. Please refresh and try again.";
        return reply(409, { error: safeMessage });
      }
      unlockId = createdUnlockId;
    }

    const returnAnchor = `start-playtest-${gameLinkId}`;
    const successUrl = `${origin}/my-submissions?reciprocity_unlock=success&session_id={CHECKOUT_SESSION_ID}&game_link_id=${encodeURIComponent(gameLinkId)}#${returnAnchor}`;
    const cancelUrl = `${origin}/my-submissions?reciprocity_unlock=cancelled&game_link_id=${encodeURIComponent(gameLinkId)}#${returnAnchor}`;

    const session = await stripePostForm("checkout/sessions", {
      mode: "payment",
      "payment_method_types[0]": "card",
      "line_items[0][price_data][currency]": price.currency,
      "line_items[0][price_data][unit_amount]": String(price.amountMinor),
      "line_items[0][price_data][product_data][name]": "Playtested one-time campaign unlock",
      "line_items[0][price_data][product_data][description]":
        `One-time unlock for one additional campaign. Total: ${price.formattedAmount}. Stripe processing costs are covered by Playtested.`,
      "line_items[0][quantity]": "1",
      "metadata[developer_reciprocity_unlock_id]": unlockId,
      "metadata[developer_reciprocity_payment_mode]": testMode ? "test" : "live",
      "metadata[developer_reciprocity_admin_preview]": adminPreview ? "true" : "false",
      "metadata[developer_user_id]": user.id,
      "metadata[game_link_id]": gameLinkId,
      "metadata[amount_minor]": String(price.amountMinor),
      "metadata[currency]": price.currency,
      "metadata[card_country_estimate]": price.cardCountryEstimate,
      "metadata[fx_source]": price.fxSource,
      "metadata[fx_reference_date]": price.fxReferenceDate ?? "",
      "payment_intent_data[metadata][developer_reciprocity_unlock_id]": unlockId,
      "payment_intent_data[metadata][developer_reciprocity_payment_mode]": testMode ? "test" : "live",
      "payment_intent_data[metadata][developer_reciprocity_admin_preview]": adminPreview ? "true" : "false",
      "payment_intent_data[metadata][developer_user_id]": user.id,
      "payment_intent_data[metadata][game_link_id]": gameLinkId,
      "payment_intent_data[metadata][amount_minor]": String(price.amountMinor),
      "payment_intent_data[metadata][currency]": price.currency,
      "payment_intent_data[metadata][card_country_estimate]": price.cardCountryEstimate,
      client_reference_id: unlockId,
      // Stripe requires at least 30 minutes from session creation. A two-minute
      // buffer avoids rejecting the request after server/network latency while
      // remaining inside the 35-minute pending-unlock reuse window.
      expires_at: String(Math.floor(Date.now() / 1000) + 32 * 60),
      success_url: successUrl,
      cancel_url: cancelUrl,
    }, `playtested-reciprocity-${testMode ? "test" : "live"}-unlock-${unlockId}`, undefined, stripeSecret);

    if (typeof session.id !== "string" || typeof session.url !== "string") {
      throw new Error("Stripe did not return a valid Checkout Session.");
    }

    if (!testMode) {
      const { data: saved, error: saveError } = await admin.rpc("set_developer_reciprocity_unlock_session", {
        p_unlock_id: unlockId,
        p_user_id: user.id,
        p_session_id: session.id,
      });
      if (saveError || saved !== true) throw saveError ?? new Error("Checkout Session could not be linked to the unlock.");
    }

    return reply(200, {
      url: session.url,
      amountMinor: price.amountMinor,
      currency: price.currency,
      formattedAmount: price.formattedAmount,
      cardCountryEstimate: price.cardCountryEstimate,
      paymentMode: testMode ? "test" : "live",
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error("[developer-reciprocity-checkout] Checkout creation failed:", detail);
    return reply(500, { error: "Stripe Checkout could not be started. Please try again. No payment has been taken." });
  }
}
