import fs from "node:fs";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import {
  calculateCampaignUnlockLocalPrice,
  roundToNearestEnding99,
} from "../lib/developer-reciprocity/pricing.mjs";
import { canPurchaseReciprocityUnlock } from "../lib/developer-reciprocity/eligibility.mjs";

const db = new PGlite();
const user = "1281af8d-0681-4f06-8cfa-9b045b39e883";
const other = "82000000-0000-4000-8000-000000000002";
const id = n => `82000000-0000-4000-8000-${String(n).padStart(12,"0")}`;
const one = async (sql,args=[]) => (await db.query(sql,args)).rows[0];

try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    create schema playtested_studios;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
    create table public.community_playtests(
      id uuid primary key,
      developer_id uuid not null,
      status text not null,
      published_at timestamptz
    );
    create table public.community_game_tests(
      id uuid primary key,
      tester_id uuid not null,
      playtest_id uuid,
      status text not null,
      review_outcome text not null,
      reviewed_at timestamptz,
      submitted_at timestamptz,
      claimed_at timestamptz not null default now(),
      replacement_at timestamptz
    );
    create table playtested_studios.tester_tips(
      id uuid primary key,
      developer_id uuid not null,
      status text not null,
      paid_at timestamptz,
      refunded_amount_pence integer not null default 0,
      created_at timestamptz not null default now()
    );
    insert into auth.users values ('1281af8d-0681-4f06-8cfa-9b045b39e883'),('82000000-0000-4000-8000-000000000002');
  `);

  const migration = fs.readFileSync("supabase/migrations/20261212090000_developer_reciprocity_unlocks.sql","utf8");
  await db.exec(migration);

  await db.exec("set test.uid='1281af8d-0681-4f06-8cfa-9b045b39e883'");
  let status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.enabled,true);
  assert.equal(status.published_campaigns_since_activation,0);
  assert.equal(status.free_campaign_remaining,true);
  assert.equal(status.eligible_to_publish,true);

  await db.query("insert into public.community_playtests values($1,$2,'draft',null)",[id(1),user]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.published_campaigns_since_activation,0);

  await db.query("update public.community_playtests set status='open',published_at=now() where id=$1",[id(1)]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.published_campaigns_since_activation,1);
  assert.equal(status.free_campaign_remaining,false);
  assert.equal(status.eligible_to_publish,false);

  await assert.rejects(
    db.query("insert into public.community_playtests values($1,$2,'open',now())",[id(2),user]),
    /Your first campaign is free/
  );

  await db.query("insert into playtested_studios.tester_tips(id,developer_id,status,paid_at,refunded_amount_pence) values($1,$2,'paid',now(),0)",[id(101),user]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.available_unlock_count,1);
  await db.query("insert into public.community_playtests values($1,$2,'open',now())",[id(2),user]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.published_campaigns_since_activation,2);
  assert.equal(status.available_unlock_count,0);
  assert.equal(status.eligible_to_publish,false);

  await db.query("insert into public.community_playtests values($1,$2,'open',now())",[id(900),other]);
  await db.query("insert into public.community_game_tests(id,tester_id,playtest_id,status,review_outcome,reviewed_at) values($1,$2,$3,'reviewed','accepted',now())",[id(102),user,id(900)]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.available_unlock_count,1);
  await db.query("insert into public.community_playtests values($1,$2,'open',now())",[id(3),user]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.published_campaigns_since_activation,3);
  assert.equal(status.available_unlock_count,0);

  await db.query("insert into playtested_studios.tester_tips(id,developer_id,status,paid_at,refunded_amount_pence) values($1,$2,'paid',now(),500)",[id(103),user]);
  await db.query("insert into public.community_game_tests(id,tester_id,playtest_id,status,review_outcome,reviewed_at,replacement_at) values($1,$2,$3,'reviewed','accepted',now(),now())",[id(104),user,id(900)]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.available_unlock_count,0);

  await db.query("update public.community_playtests set status='paused' where id=$1",[id(3)]);
  await db.query("update public.community_playtests set status='open' where id=$1",[id(3)]);
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.published_campaigns_since_activation,3);

  await db.exec("set test.uid='82000000-0000-4000-8000-000000000002'");
  status = await one("select * from public.get_my_developer_reciprocity_status()");
  assert.equal(status.enabled,false);
  assert.equal(status.eligible_to_publish,true);
  await db.query("insert into public.community_playtests values($1,$2,'open',now())",[id(4),other]);

  await db.exec("set test.uid='1281af8d-0681-4f06-8cfa-9b045b39e883'");
  await db.query("insert into public.community_playtests values($1,$2,'draft',null)",[id(5),user]);
  await assert.rejects(
    db.query("update public.community_playtests set status='open',published_at=now() where id=$1",[id(5)]),
    /Your first campaign is free/
  );

  const ui = fs.readFileSync("app/components/StartPlaytest.tsx","utf8");
  const paidMigration = fs.readFileSync("supabase/migrations/20261212160000_developer_reciprocity_paid_unlocks.sql","utf8");
  const readyMessageMigration = fs.readFileSync("supabase/migrations/20261217230000_developer_reciprocity_unlock_ready_message.sql","utf8");
  const regionalMessageMigration = fs.readFileSync("supabase/migrations/20261218000600_developer_reciprocity_local_currency_error_copy.sql","utf8");
  const recurringCheckoutGateMigration = fs.readFileSync("supabase/migrations/20261218090100_reciprocity_next_campaign_checkout_gate.sql","utf8");
  const checkout = fs.readFileSync("app/api/developer-reciprocity/checkout/route.ts","utf8");
  const verify = fs.readFileSync("app/api/developer-reciprocity/checkout/verify/route.ts","utf8");
  const webhook = fs.readFileSync("app/api/stripe/webhook/route.ts","utf8");
  const dashboard = fs.readFileSync("app/my-submissions/page.tsx","utf8");
  const launchMigration = fs.readFileSync("supabase/migrations/20261217235000_reciprocity_credit_free_plan_extra_campaign.sql","utf8");
  const eligibilityMigration = fs.readFileSync("supabase/migrations/20261217235600_reciprocity_credit_eligibility_override.sql","utf8");
  const exemptionMigration = fs.readFileSync("supabase/migrations/20261217240000_developer_reciprocity_permanent_exemptions.sql","utf8");
  const localCurrencyMigration = fs.readFileSync("supabase/migrations/20261218000500_reciprocity_local_currency_unlocks.sql","utf8");
  const localPrice = fs.readFileSync("lib/developer-reciprocity/pricing.mjs","utf8");
  const unlockPrice = fs.readFileSync("lib/developer-reciprocity/unlock-pricing.ts","utf8");
  const priceQuoteRoute = fs.readFileSync("app/api/developer-reciprocity/checkout/quote/route.ts","utf8");
  const startAnotherAt = ui.indexOf("Ready for another playtest?");
  const startAllowanceAt = ui.indexOf("<CampaignAllowancePanel", startAnotherAt);
  const startAnotherSection = ui.slice(startAnotherAt, startAllowanceAt);
  assert.ok(ui.includes("get_my_developer_reciprocity_status"));
  assert.ok(ui.includes("reciprocityStatus?.enabled && !reciprocityStatus.eligible_to_publish"));
  assert.ok(ui.includes("Where was your payment card issued?"));
  assert.ok(ui.includes("canPurchaseReciprocityUnlock(eligibility)"));
  assert.ok(ui.includes("reciprocityStatus.published_campaigns_since_activation > 0"));
  assert.ok(ui.includes("const showOneTimeCampaignCheckout ="));
  assert.ok(ui.includes("const adminCheckoutPreviewOnly ="));
  assert.ok(!ui.includes("Admin preview only."));
  assert.ok(!ui.includes("Admin preview"));
  assert.ok(!ui.includes("Open live checkout"));
  assert.ok(ui.includes("startReciprocityUnlockCheckout(adminCheckoutPreviewOnly)"));
  assert.ok(ui.includes("(!adminCheckoutPreviewOnly && accountHasActivePlaytest)"));
  assert.ok(ui.includes("After your first campaign has launched, you can also buy one one-time unlock for the next campaign"));
  assert.ok(recurringCheckoutGateMigration.includes("Reciprocity unlock required:"));
  assert.ok(recurringCheckoutGateMigration.includes("elsif reciprocity_credit_available then"));
  assert.ok(recurringCheckoutGateMigration.includes("playtested_studios.first_launch(public.community_playtests,timestamptz)"));
  assert.ok(recurringCheckoutGateMigration.includes("reciprocity_first_free:=true"));
  assert.ok(recurringCheckoutGateMigration.includes("not reciprocity_credit_available and not reciprocity_first_free"));
  assert.ok(recurringCheckoutGateMigration.includes("this canonical game's existing"));

  assert.ok(checkout.includes("published_campaigns_since_activation") && checkout.includes("Launch it before purchasing an additional campaign unlock"));
  assert.ok(!ui.includes("adminTestCheckoutAllowed"));
  assert.ok(ui.includes("void startReciprocityUnlockCheckout(adminCheckoutPreviewOnly);"));
  assert.ok(ui.includes("One-time campaign unlock"));
  assert.ok(ui.includes("Your first campaign after activation is free. No payment is needed for this launch."));
  assert.ok(ui.includes("This game must be eligible for Tester Hub before a paid campaign unlock can be purchased."));
  assert.ok(ui.includes("The regional price has updated. Review the new total before continuing to Stripe."));
  assert.ok(ui.includes("option value=\"FR\">EEA / Europe (EUR)"));
  assert.ok(ui.includes("unlockPriceQuote?.formattedAmount"));
  assert.ok(ui.includes("max-w-2xl"));
  assert.ok(ui.includes("grid min-w-0 grid-cols-1 gap-2 sm:flex sm:flex-wrap"));
  assert.ok(ui.includes("w-full min-w-0 max-w-full"));
  assert.ok(ui.includes("min-h-11 w-full min-w-0"));
  assert.ok(ui.includes("reciprocityStatus.available_unlock_count > 0"));
  assert.ok(ui.includes("(!adminCheckoutPreviewOnly && accountHasActivePlaytest)"));
  assert.ok(startAnotherAt >= 0 && startAllowanceAt > startAnotherAt);
  assert.ok(startAnotherSection.includes("Start another playtest"));
  assert.ok(!startAnotherSection.includes("disabled="));
  assert.ok(ui.includes("if (publish && accountHasActivePlaytest)"));
  assert.ok(!ui.includes("disabled={accountHasActivePlaytest || developerPlan.loading"));

  assert.ok(ui.includes("Payment confirmed. ${formattedPaidAmount} has unlocked one campaign."));
  assert.ok(launchMigration.includes("if usage.next_at is not null and not reciprocity_credit_available then"));
  assert.ok(launchMigration.includes("if game_ready>launched and not reciprocity_credit_available then"));
  assert.ok(launchMigration.includes("private.sync_developer_reciprocity_credits(c.developer_id)"));
  assert.ok(eligibilityMigration.includes("public.get_playtest_eligibility(uuid,uuid,uuid)"));
  assert.ok(eligibilityMigration.includes("and allowed"));
  assert.ok(eligibilityMigration.includes("not r.has_active_playtest or r.active_playtest_status='draft'"));
  assert.ok(eligibilityMigration.includes("private.sync_developer_reciprocity_credits(auth.uid())"));
  assert.ok(eligibilityMigration.includes("if reciprocity_credit_available then"));
  assert.ok(eligibilityMigration.includes("One additional campaign unlock is available through community reciprocity."));
  assert.ok(exemptionMigration.includes("private.developer_reciprocity_exemptions"));
  assert.ok(exemptionMigration.includes("Invent a Gadget: Lab"));
  assert.ok(exemptionMigration.includes("public.get_my_developer_reciprocity_status()"));
  assert.ok(exemptionMigration.includes("private.enforce_developer_reciprocity_publish()"));
  assert.ok(exemptionMigration.includes("playtested_studios.first_launch"));
  assert.ok(exemptionMigration.includes("public.get_playtest_eligibility"));
  assert.ok(exemptionMigration.includes("public.create_developer_reciprocity_unlock_payment"));
  assert.ok(readyMessageMigration.includes("A £6.99 one-time unlock will be available soon."));
  assert.ok(readyMessageMigration.includes("Use the one-time campaign unlock option to publish one additional campaign."));
  assert.ok(regionalMessageMigration.includes("Pay £6.99 for a one-time unlock of one additional campaign."));
  assert.ok(regionalMessageMigration.includes("Use the one-time campaign unlock option to publish one additional campaign."));
  assert.ok(regionalMessageMigration.includes("position(v_new in v_definition) = 0"));
  assert.ok(!ui.toLowerCase().includes("rounded to the nearest .99"));
  assert.ok(!ui.toLowerCase().includes("current exchange rate"));
  assert.ok(!ui.includes("The price is converted from £6.99"));
  assert.ok(ui.includes("Playtested covers the processing fee"));
  assert.ok(ui.includes("No processing fee is added to your total."));
  assert.ok(ui.includes('aria-labelledby="reciprocity-order-review-title"'));
  assert.ok(ui.includes("Review your order"));
  assert.ok(ui.includes("Continue to Stripe"));
  assert.ok(ui.includes("setUnlockReviewOpen(true)"));
  assert.ok(!ui.includes("Admin preview only."));
  assert.ok(!ui.includes("Open live checkout"));
  assert.ok(checkout.includes("+ 32 * 60"));
  assert.ok(checkout.includes("[developer-reciprocity-checkout] Checkout creation failed:"));
  assert.ok(!ui.toLowerCase().includes("unlock is coming soon"));
  assert.ok(paidMigration.includes("amount_pence integer not null default 699"));
  assert.ok(paidMigration.includes("create_developer_reciprocity_unlock_payment"));
  assert.ok(paidMigration.includes("complete_developer_reciprocity_unlock_payment"));
  // Admin test checkout is isolated from every live payment path.
  assert.ok(checkout.includes("process.env.STRIPE_SECRET_KEY"));
  assert.ok(checkout.includes("process.env.STRIPE_RECIPROCITY_TEST_SECRET_KEY"));
  assert.ok(checkout.includes('startsWith("sk_test_")'));
  assert.ok(checkout.includes('startsWith("sk_live_")'));
  assert.ok(checkout.includes('profile?.role === "admin"'));
  assert.ok(checkout.includes("reciprocityStatus?.enabled === true"));
  assert.ok(checkout.includes("const testMode = body?.testMode === true"));
  assert.ok(checkout.includes("const adminPreview = body?.adminPreview === true"));
  assert.ok(checkout.includes("if (adminPreview && !isEnabledAdminTestAccount)"));
  assert.ok(checkout.includes("if (!testMode && !adminPreview)"));
  assert.ok(checkout.includes("if (!adminPreview) {"));
  assert.ok(checkout.includes('metadata[developer_reciprocity_admin_preview]'));
  assert.ok(checkout.includes("if (testMode && !isEnabledAdminTestAccount)"));
  assert.ok(checkout.includes("if (!testMode)"));
  assert.ok(checkout.includes("isEnabledAdminTestAccount"));
  assert.ok(checkout.includes("const stripeSecret = testMode\n      ? process.env.STRIPE_RECIPROCITY_TEST_SECRET_KEY"));
  assert.ok(checkout.includes('developer_reciprocity_payment_mode'));
  assert.ok(!checkout.includes("isEnabledAdminTestAccount && !testMode"));
  assert.ok(checkout.includes("if (testMode && !isEnabledAdminTestAccount)"));
  assert.ok(checkout.includes("if (!testMode && reciprocityStatus?.enabled !== true)"));
  assert.ok(checkout.includes('import { randomUUID } from "node:crypto"'));
  const sandboxUnlockStart = checkout.indexOf("// Admin test sessions use an ephemeral reference only.");
  const testModeUnlockStart = checkout.indexOf("if (testMode) {\n      unlockId = randomUUID();", sandboxUnlockStart);
  const testModeUnlockEnd = checkout.indexOf("} else {", testModeUnlockStart);
  const liveUnlockCreate = checkout.indexOf('"create_developer_reciprocity_unlock_payment"');
  assert.ok(sandboxUnlockStart >= 0 && testModeUnlockStart > sandboxUnlockStart);
  assert.ok(testModeUnlockEnd > testModeUnlockStart && liveUnlockCreate > testModeUnlockEnd);
  const sandboxUnlockSetup = checkout.slice(testModeUnlockStart, testModeUnlockEnd);
  assert.ok(sandboxUnlockSetup.includes("unlockId = randomUUID()"));
  assert.ok(!sandboxUnlockSetup.includes("admin.rpc("));
  assert.ok(checkout.includes("if (!testMode) {\n      const { data: saved, error: saveError }"));
  assert.ok(verify.includes("campaign_unlock_granted: false"));
  assert.ok(verify.includes('payment_mode: "test"'));
  const sandboxVerifyStart = verify.indexOf("// A completed Stripe test session proves that the sandbox checkout works");
  const liveCompletionStart = verify.indexOf('const { data: completed, error: completeError }');
  assert.ok(sandboxVerifyStart >= 0 && liveCompletionStart > sandboxVerifyStart);
  assert.ok(verify.slice(sandboxVerifyStart, liveCompletionStart).includes("return reply(200"));
  assert.ok(verify.slice(sandboxVerifyStart, liveCompletionStart).includes("campaign_unlock_granted: false"));
  assert.ok(ui.includes("No real payment or campaign credit was created."));
  assert.ok(webhook.includes("if (isTestModePlatformUnlock && metadataUnlockId)"));
  const sandboxWebhookStart = webhook.indexOf("if (isTestModePlatformUnlock && metadataUnlockId)");
  const liveWebhookStart = webhook.indexOf('if (event.type === "application_fee.created"', sandboxWebhookStart);
  assert.ok(sandboxWebhookStart >= 0 && liveWebhookStart > sandboxWebhookStart);
  const sandboxWebhookBlock = webhook.slice(sandboxWebhookStart, liveWebhookStart);
  assert.ok(sandboxWebhookBlock.includes("return NextResponse.json({ received: true, sandbox: true })"));
  assert.ok(!sandboxWebhookBlock.includes("complete_developer_reciprocity_unlock_payment"));
  assert.ok(checkout.includes('"line_items[0][price_data][currency]": price.currency'));
  assert.ok(checkout.includes('"line_items[0][price_data][unit_amount]": String(price.amountMinor)'));
  assert.ok(checkout.includes("p_amount_pence: price.amountMinor"));
  assert.ok(checkout.includes("p_currency: price.currency"));
  assert.ok(checkout.includes('"metadata[game_link_id]": gameLinkId'));
  assert.ok(checkout.includes("game_developer_links"));
  assert.ok(checkout.includes("get_playtest_eligibility"));
  assert.ok(checkout.includes("canPurchaseReciprocityUnlock(eligibility)"));
  assert.ok(checkout.includes("community_playtests"));
  assert.ok(checkout.includes('in("status", ["open", "paused"])'));
  assert.ok(checkout.includes("Close your other active playtest before paying"));
  assert.ok(checkout.includes("No payment has been started."));
  assert.ok(checkout.includes("reciprocity_unlock=success"));
  assert.ok(priceQuoteRoute.includes("getDeveloperReciprocityUnlockPrice"));
  assert.ok(priceQuoteRoute.includes("cardCountry"));
  assert.ok(unlockPrice.includes("getMinimumRetainedMarginQuote"));
  assert.ok(unlockPrice.includes("calculateCampaignUnlockLocalPrice"));
  assert.ok(unlockPrice.includes("getUnbufferedGbpToCurrencyRate"));
  assert.ok(unlockPrice.includes("unbuffered current ECB"));
  assert.ok(localPrice.includes("roundToNearestEnding99"));
  assert.ok(localCurrencyMigration.includes("developer_reciprocity_unlock_payments_card_country_check"));
  assert.ok(localCurrencyMigration.includes("p_card_country_estimate"));
  assert.ok(localCurrencyMigration.includes("fx_reference_date"));
  assert.ok(localCurrencyMigration.includes("round(p_fx_rate, 10)"));
  assert.ok(localCurrencyMigration.includes("Keep the original three-argument GBP-only completion RPC"));
  assert.ok(localCurrencyMigration.includes("create function public.complete_developer_reciprocity_unlock_payment("));
  assert.ok(localCurrencyMigration.includes("Keep the original one-argument GBP-only RPC"));
  assert.ok(localCurrencyMigration.includes("p_amount_pence integer"));
  assert.ok(localCurrencyMigration.includes("p_currency text"));
  assert.ok(localCurrencyMigration.includes("stripe_checkout_session_id is null or stripe_checkout_session_id=p_session_id"));
  assert.ok(localCurrencyMigration.includes("set status='paid',stripe_checkout_session_id=p_session_id"));
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"Reciprocity unlock required: your first campaign is free; each campaign after that needs an earned community credit or a one-time paid unlock.",
  }),true);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"Your first campaign after activation is free.",
  }),false);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:true,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"Free allowance available: 1 of 1 free campaigns used.",
  }),false);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"Free allowance used: 1 of 1 free campaigns used. Next campaign available soon.",
  }),true);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"This canonical game is in its 30-day Free launch cooldown.",
  }),true);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"Complete initial listing admission and obtain admin approval before publishing to Tester Hub.",
  }),false);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:true,active_playtest_status:"open",
    tester_hub_reason:"Free allowance used: 1 of 1 free campaigns used.",
  }),false);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:true,has_active_playtest:false,active_playtest_status:null,
    tester_hub_reason:"Free allowance: 0 of 1 free campaigns used; save a draft to publish.",
  }),false);
  assert.equal(canPurchaseReciprocityUnlock({
    tester_hub_eligible:false,has_active_playtest:true,active_playtest_status:"open",
    tester_hub_reason:"Reciprocity unlock required: one more campaign needs an unlock.",
  }),false);
  assert.equal(canPurchaseReciprocityUnlock(null),false);
  assert.equal(roundToNearestEnding99(699),699);
  assert.equal(roundToNearestEnding99(700),699);
  assert.equal(roundToNearestEnding99(875),899);
  assert.equal(roundToNearestEnding99(936),899);
  assert.equal(roundToNearestEnding99(1299),1299);
  assert.equal(roundToNearestEnding99(1300),1299);
  assert.equal(calculateCampaignUnlockLocalPrice(699,1.192),799);
  assert.equal(calculateCampaignUnlockLocalPrice(699,1.28),899);
  assert.equal(calculateCampaignUnlockLocalPrice(699,1.84),1299);
  assert.throws(() => roundToNearestEnding99(0));
  assert.ok(verify.includes('session.payment_status !== "paid"'));
  assert.ok(verify.includes("!Number.isSafeInteger(amountMinor)"));
  assert.ok(verify.includes("p_amount_pence: amountMinor"));
  assert.ok(verify.includes("p_currency: currency"));
  assert.ok(webhook.includes('object.payment_status !== "paid"'));
  assert.ok(webhook.includes("!Number.isSafeInteger(amountMinor)"));
  assert.ok(webhook.includes("p_amount_pence: amountMinor"));
  assert.ok(webhook.includes("p_currency: currency"));
  assert.ok(webhook.includes("process.env.STRIPE_WEBHOOK_SECRET"));
  assert.ok(webhook.includes("process.env.STRIPE_RECIPROCITY_TEST_WEBHOOK_SECRET"));
  assert.ok(webhook.includes("isTestModePlatformUnlock"));
  assert.ok(webhook.includes('eventObjectIdForRouting.startsWith("cs_test_")'));
  assert.ok(webhook.includes('requestedUnlockMode === "test"'));
  assert.ok(webhook.includes("metadataAmount !== amountMinor"));
  assert.ok(webhook.includes("metadataCurrency !== currency"));
  assert.ok(dashboard.includes('id={`start-playtest-${game.linkId}`}'));
  assert.ok(dashboard.includes("unlockReturnSessionId"));

  console.log("Developer reciprocity: first free launch, qualifying action credits, GBP/EUR/USD/CAD card-origin pricing, .99 rounding, Stripe Checkout reconciliation, owner/game validation and return-to-game flow PASS");
} finally {
  await db.close();
}
