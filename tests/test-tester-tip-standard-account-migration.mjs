import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const standardAccountMigration = await readFile(new URL(
  "../supabase/migrations/20261214095000_tester_tip_standard_managed_accounts.sql",
  import.meta.url,
), "utf8");
const migration = await readFile(new URL(
  "../supabase/migrations/20261214095100_tester_tip_standard_account_migration_notifications.sql",
  import.meta.url,
), "utf8");
const reonboardingMigration = await readFile(new URL(
  "../supabase/migrations/20261217120000_tester_tip_reonboarding_notifications.sql",
  import.meta.url,
), "utf8");
const payoutSetupEmail = await readFile(new URL(
  "../lib/tester-tips/payout-setup-email.mjs",
  import.meta.url,
), "utf8");


  const checkoutSource = await readFile(new URL(
    "../app/api/tester-tips/checkout/route.ts", import.meta.url,
  ), "utf8");
  assert.match(checkoutSource, /tester_tip_has_legacy_express_account/);
  assert.match(checkoutSource, /notify_tester_tip_standard_account_required/);
  assert.match(checkoutSource, /TESTER_STANDARD_PAYOUT_SETUP_REQUIRED/);
  assert.match(payoutSetupEmail, /Please re-onboard through your Playtested account to connect and verify a new Stripe-managed payout account/);
  assert.doesNotMatch(payoutSetupEmail, /Stripe Express account cannot be converted/);
  assert.match(payoutSetupEmail, /tester-tip-standard-reonboard-required-v2/);
  assert.match(reonboardingMigration, /the tester has completed the new Stripe payout setup and is verified to receive tips/);
  assert.doesNotMatch(checkoutSource, /Notifications are currently disabled/,
    "checkout must not claim notifications are disabled after sending them");
  assert.doesNotMatch(checkoutSource, /They have been notified to complete setup/,
    "checkout must not claim a notice was sent when notifications are disabled");
  const quoteSource = await readFile(new URL(
    "../app/api/tester-tips/quote/route.ts", import.meta.url,
  ), "utf8");
  const promptSource = await readFile(new URL(
    "../app/components/TesterTipsPrompt.tsx", import.meta.url,
  ), "utf8");
  const webhookSource = await readFile(new URL(
    "../app/api/stripe/webhook/route.ts", import.meta.url,
  ), "utf8");
  assert.doesNotMatch(quoteSource, /Notifications are currently disabled/,
    "quote must not claim notifications are disabled after sending them");

  assert.match(quoteSource, /loadTesterTipSettlementCurrency/,
    "quote must verify the tester's primary settlement currency and external bank accounts");
  assert.match(quoteSource, /p_settlement_currency: settlementCurrency/,
    "quote must select a processing rule for the exact settlement currency");
  assert.match(checkoutSource, /loadTesterTipSettlementCurrency/,
    "checkout must independently re-verify the tester's settlement currency");
  assert.match(checkoutSource, /readTesterTipSettlementCurrencySnapshot/,
    "checkout recovery must compare the saved settlement currency with the live Stripe account");
  assert.match(checkoutSource, /p_settlement_currency: settlementCurrency/,
    "checkout must use the settlement-currency-specific processing rule");
  assert.match(quoteSource, /calculateLocalCurrencyTesterTipPricing/,
    "quotes must calculate local-currency fees and minimum retained margin");
  assert.match(checkoutSource, /calculateLocalCurrencyTesterTipPricing/,
    "checkout must independently calculate local-currency fees and minimum retained margin");
  assert.match(checkoutSource, /price_data\]\[currency\]": chargeCurrency/,
    "all checkout line items must use the verified local charge currency");
  assert.doesNotMatch(checkoutSource, /price_data\]\[currency\]": "gbp"/,
    "checkout must not hard-code GBP line items for international testers");



  const statusSource = await readFile(new URL(
    "../app/api/tester-tips/connect/status/route.ts", import.meta.url,
  ), "utf8");
  assert.match(statusSource, /const ready = cardPaymentsStatus === "active"[\s\S]*stripeBalancePayoutsStatus === "active"/,
    "Merchant readiness requires both active card payments and Stripe Balance Payouts");
  assert.match(promptSource, /!data\.ready/,
    "the tester prompt must remain visible until the complete Stripe account is ready");
  assert.doesNotMatch(promptSource, /!data\.cardPaymentsActive/,
    "card payments alone must not hide the payout setup prompt");
  assert.match(webhookSource, /fee_rules_snapshot/,
    "the webhook must read the settlement currency saved with the checkout");
  assert.match(webhookSource, /expectedSettlementCurrency !== settlementCurrency/,
    "automatic reconciliation must stop if Stripe's actual settlement currency differs from the saved quote");
  assert.match(statusSource, /capabilities\?\.stripe_balance\?\.payouts\?\.status/,
    "Merchant readiness must verify the automatically provisioned Stripe Balance Payouts capability");
  assert.match(statusSource, /getTesterTipChargeCurrency/,
    "tester eligibility must use the local charge currency mapped from the verified Stripe account country");
  assert.match(statusSource, /loadTesterTipSettlementCurrency/,
    "tester eligibility must verify the primary settlement currency and external bank accounts");
  assert.doesNotMatch(statusSource, /settlementCurrency === "gbp"/,
    "tester eligibility must not remain GBP-only after local-currency rollout");
  assert.doesNotMatch(statusSource, /configuration\?\.recipient|stripe_transfers/,
    "Merchant readiness must not use Recipient-only transfer capabilities");
  assert.match(checkoutSource, /payoutsStatus !== "active"/,
    "checkout must block when Stripe bank payouts are not active");
  assert.match(quoteSource, /payoutsStatus !== "active"/,
    "quote must block when Stripe bank payouts are not active");
  const accountStatusUi = await readFile(new URL(
    "../app/components/TesterPayoutSetup.tsx", import.meta.url,
  ), "utf8");
  assert.match(accountStatusUi, /data\.canReceiveTips === true/,
    "tester UI must show active only when Stripe onboarding and GBP tip eligibility are both verified");
  assert.match(accountStatusUi, /data\.ready === true && data\.tipCurrencySupported === false/,
    "tester UI must distinguish a Stripe-ready account whose settlement currency is not yet supported");

const db = new PGlite();
try {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;
    CREATE SCHEMA playtested_studios;
    CREATE TABLE public.profiles(id uuid PRIMARY KEY, role text);
    CREATE TABLE public.community_playtests(
      id uuid PRIMARY KEY, developer_id uuid NOT NULL, title text
    );
    CREATE TABLE public.community_game_tests(
      id uuid PRIMARY KEY, playtest_id uuid NOT NULL, tester_id uuid,
      status text, review_outcome text, replacement_at timestamptz,
      feedback_usefulness text
    );
    CREATE TABLE public.notifications(
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      recipient_id uuid NOT NULL, kind text NOT NULL, title text NOT NULL,
      message text NOT NULL, href text, entity_type text, entity_id uuid, dedupe_key text
    );
    ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
      CHECK (kind IN ('existing_notification_kind'));
    CREATE UNIQUE INDEX notifications_recipient_dedupe_idx
      ON public.notifications(recipient_id,dedupe_key) WHERE dedupe_key IS NOT NULL;
    CREATE TABLE public.notification_delivery_keys(
      recipient_id uuid NOT NULL, dedupe_key text NOT NULL,
      PRIMARY KEY(recipient_id,dedupe_key)
    );
    CREATE TABLE playtested_studios.tester_stripe_accounts(
      tester_id uuid PRIMARY KEY, stripe_account_id text, merchant_stripe_account_id text,
      standard_merchant_stripe_account_id text
    );
    CREATE TABLE playtested_studios.tester_tip_payout_setup_waitlist(
      test_id uuid NOT NULL, developer_id uuid NOT NULL, tester_id uuid NOT NULL,
      tip_amount_pence integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      notified_ready_at timestamptz, PRIMARY KEY(test_id,developer_id)
    );
  `);
  await db.exec(standardAccountMigration);
  await db.exec(migration);
  await db.exec(reonboardingMigration);

  const developer = "90000000-0000-4000-8000-000000000001";
  const legacyTester = "90000000-0000-4000-8000-000000000002";
  const newTester = "90000000-0000-4000-8000-000000000003";
  const transferOnlyTester = "90000000-0000-4000-8000-000000000004";
  const pendingStandardTester = "90000000-0000-4000-8000-000000000005";
  const campaign = "20000000-0000-4000-8000-000000000001";
  const feedback = "10000000-0000-4000-8000-000000000001";
  const pendingFeedback = "10000000-0000-4000-8000-000000000002";

  await db.query("INSERT INTO profiles(id,role) VALUES ($1,'developer'),($2,'tester'),($3,'tester'),($4,'tester'),($5,'tester')",
    [developer, legacyTester, newTester, transferOnlyTester, pendingStandardTester]);
  await db.query("INSERT INTO community_playtests(id,developer_id,title) VALUES ($1,$2,$3)",
    [campaign, developer, "Ashen Hollow"]);
  await db.query(`INSERT INTO community_game_tests(
    id,playtest_id,tester_id,status,review_outcome,replacement_at,feedback_usefulness
  ) VALUES
    ($1,$2,$3,'reviewed','accepted',NULL,'useful'),
    ($4,$2,$5,'reviewed','accepted',NULL,'useful')`,
    [feedback,campaign,legacyTester,pendingFeedback,pendingStandardTester]);
  await db.query("INSERT INTO playtested_studios.tester_stripe_accounts(tester_id,merchant_stripe_account_id) VALUES ($1,'acct_legacy123')",
    [legacyTester]);
  await db.query("INSERT INTO playtested_studios.tester_stripe_accounts(tester_id,stripe_account_id) VALUES ($1,'acct_transfer123')",
    [transferOnlyTester]);
  await db.query("INSERT INTO playtested_studios.tester_stripe_accounts(tester_id,standard_merchant_stripe_account_id) VALUES ($1,'acct_standardpending')",
    [pendingStandardTester]);

  // A legacy Express mapping and its historical ID must survive Standard onboarding.
  await db.query("SELECT public.tester_tip_save_standard_merchant_account($1,$2)",
    [legacyTester,"acct_standardforlegacy"]);
  const legacyMapping = (await db.query(
    "SELECT merchant_stripe_account_id,standard_merchant_stripe_account_id,standard_merchant_status FROM playtested_studios.tester_stripe_accounts WHERE tester_id=$1",
    [legacyTester]
  )).rows[0];
  assert.equal(legacyMapping.merchant_stripe_account_id,"acct_legacy123");
  assert.equal(legacyMapping.standard_merchant_stripe_account_id,"acct_standardforlegacy");
  assert.equal(legacyMapping.standard_merchant_status,"pending");
  await assert.rejects(db.query(
    "SELECT public.tester_tip_save_standard_merchant_account($1,$2)",
    [legacyTester,"acct_differentstandard"]
  ),/different Stripe Standard Merchant account is already linked/);
  await assert.rejects(db.query(
    "SELECT public.tester_tip_save_standard_merchant_account($1,$2)",
    [newTester,"acct_standardforlegacy"]
  ),/duplicate key|unique/i,"one Stripe Standard account cannot be linked to two testers");
  await assert.rejects(db.query(
    "SELECT public.tester_tip_save_standard_merchant_account($1,$2)",
    [newTester,"not_an_account"]
  ),/Invalid Stripe Standard Merchant account mapping/);
  await db.query(
    "SELECT public.tester_tip_update_merchant_account_status($1,'active',true,'[]'::jsonb)",
    [legacyTester]
  );
  assert.equal((await db.query(
    "SELECT standard_merchant_status FROM playtested_studios.tester_stripe_accounts WHERE tester_id=$1",
    [legacyTester]
  )).rows[0].standard_merchant_status,"active");
  assert.equal((await db.query(
    "SELECT has_function_privilege('authenticated','public.tester_tip_update_merchant_account_status(uuid,text,boolean,jsonb)','EXECUTE') AS allowed"
  )).rows[0].allowed,false,"authenticated users cannot update payout verification status");
  assert.equal((await db.query(
    "SELECT has_function_privilege('service_role','public.tester_tip_update_merchant_account_status(uuid,text,boolean,jsonb)','EXECUTE') AS allowed"
  )).rows[0].allowed,true);

  assert.equal((await db.query(
    "SELECT public.tester_tip_has_legacy_express_account($1) AS has_legacy", [legacyTester]
  )).rows[0].has_legacy, true);
  assert.equal((await db.query(
    "SELECT public.tester_tip_has_legacy_express_account($1) AS has_legacy", [newTester]
  )).rows[0].has_legacy, false);
  assert.equal((await db.query(
    "SELECT public.tester_tip_has_legacy_express_account($1) AS has_legacy", [transferOnlyTester]
  )).rows[0].has_legacy, false, "legacy transfer-only mappings are not misidentified as Express merchant accounts");
  assert.equal((await db.query(
    "SELECT public.tester_tip_has_legacy_express_account($1) AS has_legacy", [pendingStandardTester]
  )).rows[0].has_legacy, false);

  await db.query(`INSERT INTO playtested_studios.tester_tip_payout_setup_waitlist(
    test_id,developer_id,tester_id,tip_amount_pence,notified_ready_at
  ) VALUES ($1,$2,$3,1000,now())`, [feedback,developer,legacyTester]);

  await db.query("SELECT public.notify_tester_tip_standard_account_required($1,$2,$3)",
    [feedback,developer,1000]);
  const notices = (await db.query(
    "SELECT recipient_id,kind,title,message,href FROM notifications"
  )).rows;
  assert.equal(notices.length,1);
  assert.equal(notices[0].recipient_id,legacyTester);
  assert.equal(notices[0].kind,"tester_tip_standard_account_required");
  assert.equal(notices[0].title,"Re-onboard to receive your tip");
  assert.match(notices[0].message,/previous Playtested Stripe payout account cannot receive new tips/);
  assert.match(notices[0].message,/Please re-onboard in Account > Tester rewards/);
  assert.match(notices[0].message,/existing Stripe account and previous tip records are preserved/);
  assert.equal(notices[0].href,"/account#tester-payouts");
  assert.equal((await db.query(
    "SELECT notified_ready_at IS NULL AS reset FROM playtested_studios.tester_tip_payout_setup_waitlist WHERE test_id=$1 AND developer_id=$2",
    [feedback,developer]
  )).rows[0].reset,true,"the developer is eligible for a fresh readiness notification after Standard onboarding");

  await db.query("SELECT public.notify_tester_tip_standard_account_required($1,$2,$3)",
    [feedback,developer,1000]);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM notifications")).rows[0].n,1,
    "repeated attempts do not duplicate the migration notification");

  await assert.rejects(db.query("SELECT public.notify_tester_tip_standard_account_required($1,$2,$3)",
    [feedback,developer,200]),/Invalid tester tip payout notification details/);
  await assert.rejects(db.query("SELECT public.notify_tester_tip_standard_account_required($1,$2,$3)",
    [feedback,newTester,1000]),/developer does not own this tip recipient/);

  await db.query("SELECT public.notify_tester_tip_standard_account_required($1,$2,$3)",
    [pendingFeedback,developer,300]);
  const pendingNotice = (await db.query(
    "SELECT recipient_id,message FROM notifications WHERE recipient_id=$1", [pendingStandardTester]
  )).rows[0];
  assert.ok(pendingNotice);
  assert.match(pendingNotice.message,/£3\.00 tip/);
  assert.match(pendingNotice.message,/new Playtested Stripe payout account is not yet ready to receive tips/);
  assert.match(pendingNotice.message,/finish the Stripe setup in Account > Tester rewards/);

  assert.equal((await db.query(
    "SELECT has_function_privilege('authenticated', 'public.notify_tester_tip_standard_account_required(uuid,uuid,integer)', 'EXECUTE') AS allowed"
  )).rows[0].allowed,false);
  assert.equal((await db.query(
    "SELECT has_function_privilege('service_role', 'public.notify_tester_tip_standard_account_required(uuid,uuid,integer)', 'EXECUTE') AS allowed"
  )).rows[0].allowed,true);

  console.log("PASS legacy Express migration notification: legacy detection, clear tester message, account deep link, deduplication, ownership validation and service-role-only access.");
} finally {
  await db.close();
}
