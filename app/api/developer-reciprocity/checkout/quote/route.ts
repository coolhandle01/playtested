import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase-server";
import {
  DEVELOPER_RECIPROCITY_CARD_REGIONS,
  getDeveloperReciprocityUnlockPrice,
} from "@/lib/developer-reciprocity/unlock-pricing";

const reply = (status: number, body: Record<string, unknown>) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: Request) {
  const supabase = await createClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) return reply(401, { error: "Please sign in first." });

  const cardCountry = new URL(request.url).searchParams.get("cardCountry")?.trim().toUpperCase() ?? "";
  if (!DEVELOPER_RECIPROCITY_CARD_REGIONS.some(region => region.code === cardCountry)) {
    return reply(400, { error: "Choose where your payment card was issued." });
  }

  try {
    const quote = await getDeveloperReciprocityUnlockPrice(cardCountry);
    return reply(200, {
      cardCountryEstimate: quote.cardCountryEstimate,
      currency: quote.currency,
      amountMinor: quote.amountMinor,
      formattedAmount: quote.formattedAmount,
      fxReferenceDate: quote.fxReferenceDate,
    });
  } catch {
    return reply(503, { error: "The current exchange-rate quote is unavailable. No payment has been started; try again shortly." });
  }
}
