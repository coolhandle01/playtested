import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { testerTipNotificationsEnabled } from "../lib/tester-tips/notifications-enabled.mjs";

const read = path => readFile(new URL(path, import.meta.url), "utf8");
const [route, selector, status, checkout, quote, migration, notificationGate, feedbackUsefulness, supportedCountries, stripeServer, settlementCurrency] = await Promise.all([
  read("../app/api/tester-tips/connect/route.ts"),
  read("../app/components/TesterPayoutSetup.tsx"),
  read("../app/api/tester-tips/connect/status/route.ts"),
  read("../app/api/tester-tips/checkout/route.ts"),
  read("../app/api/tester-tips/quote/route.ts"),
  read("../supabase/migrations/20261214095000_tester_tip_standard_managed_accounts.sql"),
  read("../lib/tester-tips/notifications-enabled.mjs"),
  read("../app/components/FeedbackUsefulness.tsx"),
  read("../lib/tester-tips/supported-countries.ts"),
  read("../lib/tester-tips/server.ts"),
  read("../lib/tester-tips/settlement-currency.ts"),
]);

const serverCountries = [...supportedCountries.matchAll(/\["([A-Z]{2})",\s*"[^"]+"\]/g)].map(match => match[1]).sort();
assert.match(route, /new Set<string>\(TESTER_TIP_PAYOUT_COUNTRIES\)/, "server must use the shared payout country allowlist");
assert.match(selector, /TESTER_TIP_PAYOUT_COUNTRY_GROUPS\.map/, "country selector must group UK, EEA / Europe, USA and Canada");
assert.match(selector, /useState\("+"\)/, "payout country must start unselected");
assert.match(selector, /<option value="">Select your Stripe account country<\/option>/, "testers must actively confirm their payout country");
assert.match(selector, /status === "not_connected" && !payoutCountry/, "onboarding must remain disabled until a country is selected");
assert.equal(serverCountries.length, 32, "the allowlist must contain UK, 29 supported EEA payout countries, USA and Canada");
assert.ok(serverCountries.includes("US") && serverCountries.includes("CA"), "USA and Canada must be selectable");
assert.ok(serverCountries.includes("LI") && serverCountries.includes("NO"), "supported EEA EFTA payout countries must be selectable");
assert.ok(!serverCountries.includes("IS") && !serverCountries.includes("CH") && !serverCountries.includes("GI"), "unsupported payout countries must not be offered");

assert.match(route, /profiles"\)\.select\("roles"\)[\s\S]*roles\?\.includes\("tester"\)/,
  "only authenticated tester profiles may start onboarding");
assert.match(route, /tester_tip_get_standard_merchant_account/,
  "onboarding must check the separate Standard mapping");
assert.match(stripeServer, /STRIPE_API_VERSION = "2026-11-18\.endive"/,
  "Stripe Accounts v2 must use the API version supporting the selected responsibility configuration");
assert.match(route, /fees_collector:\s*"stripe"/);
assert.match(route, /losses_collector:\s*"stripe"/);
assert.match(route, /dashboard:\s*"full"/);
assert.match(route, /type:\s*"account_onboarding"/);
assert.match(route, /if \(!existingCountry\)[\s\S]*return reply\(409/,
  "onboarding must fail closed if Stripe does not return the existing account country");
assert.match(route, /existingCountry !== country[\s\S]*return reply\(409/,
  "an existing Stripe account country must not be silently changed");
assert.match(route, /\["identity", "defaults", "configuration\.merchant"\]/,
  "existing account verification must explicitly retrieve the Stripe responsibility and merchant configuration fields");
assert.match(route, /existingResponsibilities\?\.fees_collector !== "stripe"/,
  "existing mapped accounts must be checked for Stripe-managed fee collection before onboarding resumes");
assert.match(route, /existingResponsibilities\?\.losses_collector !== "stripe"/,
  "existing mapped accounts must be checked for Stripe-managed loss responsibility before onboarding resumes");
assert.match(route, /existingAccount\.dashboard !== "full"/,
  "existing mapped accounts must be checked for the expected full dashboard");
assert.match(route, /TESTER_STRIPE_PRICING_CONFIGURATION_IMMUTABLE/,
  "accounts created with the wrong immutable fee settings must be blocked rather than re-onboarded");
assert.match(route, /createdCountry !== country[\s\S]*TESTER_STRIPE_CREATED_ACCOUNT_COUNTRY_MISMATCH/,
  "a newly created account must have its returned Stripe country verified before the account ID is saved");
assert.match(route, /playtested-tester-merchant-v2-\$\{user\.id\}/,
  "Stripe account creation idempotency key must be stable across country retries");
assert.doesNotMatch(route, /playtested-tester-merchant-v2-\$\{country\}/,
  "country changes must not create a second account through a different idempotency key");

assert.match(notificationGate, /PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED === "true"/,
  "outbound tester-tip notifications must require explicit owner opt-in");
assert.match(quote, /testerTipNotificationsEnabled\(\)/,
  "quote route must gate both notification records and setup emails");
assert.match(checkout, /testerTipNotificationsEnabled\(\)/,
  "checkout route must gate both notification records and setup emails");
assert.match(status, /testerTipNotificationsEnabled\(\)/,
  "payout-ready notifications must remain disabled until owner opt-in");
const priorNotificationFlag = process.env.PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED;
delete process.env.PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED;
assert.equal(testerTipNotificationsEnabled(), false, "notifications must be disabled by default");
process.env.PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED = "true";
assert.equal(testerTipNotificationsEnabled(), true, "notifications may be enabled only by explicit opt-in");
if (priorNotificationFlag === undefined) delete process.env.PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED;
else process.env.PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED = priorNotificationFlag;

assert.match(status, /tester_tip_get_merchant_account/,
  "status endpoint must read the Standard account mapping");
assert.match(status, /tester_tip_has_legacy_express_account/,
  "status endpoint must identify legacy Express testers who need a new Standard account");
assert.match(status, /hasLegacyExpressAccount/,
  "status endpoint must expose the legacy migration state to the account UI");
assert.match(selector, /hasLegacyExpressAccount && status === "not_connected"/,
  "legacy Express testers must see a dedicated migration explanation");
assert.match(selector, /cannot be converted in place/,
  "the migration explanation must clarify that Express accounts are not converted in place");
assert.match(selector, /historical Playtested tip records are not deleted/,
  "the migration explanation must reassure testers that historical tip records are preserved");
assert.match(status, /cardPaymentsActive:\s*cardPaymentsStatus === "active"/);
assert.match(status, /feesCollector === "stripe"/,
  "payout-ready status must confirm Stripe collects processing fees");
assert.match(status, /lossesCollector === "stripe"/,
  "payout-ready status must confirm Stripe owns negative-balance liability");
assert.match(status, /dashboard === "full"/,
  "payout-ready status must confirm the full Stripe dashboard");
assert.match(status, /stripePricingModelReady/,
  "the status endpoint must explicitly return the verified Stripe-managed pricing state");
assert.match(status, /loadTesterTipSettlementCurrency/,
  "the status endpoint must use the shared settlement verification helper");
assert.match(settlementCurrency, /defaultCurrency: account\.default_currency/,
  "the shared helper must verify Stripe's actual primary account currency");
assert.match(settlementCurrency, /external_accounts\?object=bank_account/,
  "the shared helper must inspect external bank-account currencies for mixed settlement");
assert.match(status, /tipCurrencySupported = settlementCurrency === expectedChargeCurrency/,
  "the tester account must be tip-ready only when local charge and primary settlement currencies match");
assert.match(status, /canReceiveTips = ready && tipCurrencySupported/,
  "Stripe onboarding readiness and actual Playtested tip eligibility must remain separate");
assert.match(selector, /currency_unsupported/,
  "the tester account page must distinguish a correctly configured account from an unsupported settlement currency");
assert.match(selector, /local-currency checkout and refund reconciliation are fully verified/,
  "the tester must be told why a non-GBP settlement account cannot receive tips yet");
assert.match(selector, /Stripe-managed pricing verified/,
  "the tester account page must visibly confirm the pricing model after onboarding");
assert.match(selector, /status === "active" \|\| status === "currency_unsupported"/,
  "the pricing model confirmation must remain visible even when local-currency tips are gated");
assert.match(selector, /fees collector \{pricingModel\?\.feeCollector/,
  "the tester account page must display the fee-collector value returned by Stripe");
assert.match(selector, /Playtested now uses a new Stripe Merchant account with Stripe-managed pricing\. Stripe is responsible for collecting payment-processing fees and covering connected-account negative balances\./,
  "the setup message must use only the approved simple Stripe-managed pricing explanation");
assert.match(selector, /Stripe may offer to reuse business and payout details from an existing Stripe account\. This completes your new Playtested payout account; it does not reconnect or replace your existing Stripe account\./,
  "the hosted onboarding existing-account choice must be explained as details reuse for the new connected account");
assert.match(selector, /\(status === "not_connected" \|\| status === "pending"\) && \([\s\S]*?Stripe may offer to reuse business and payout details/,
  "the onboarding explanation must only appear while setup is required or pending");
assert.doesNotMatch(selector, /£2 monthly active-account fee|platform per-payout fee/,
  "the tester payout setup must not mention the platform's former monthly or per-payout fees");
assert.match(selector, /\(status === "not_connected" \|\| status === "pending"\) && \(/,
  "the setup explanation must disappear once Stripe confirms the account is ready");
assert.doesNotMatch(selector, /Stripe may still charge its own transaction/,
  "the setup explanation must not include extra fee caveats");
assert.match(status, /const ready = cardPaymentsStatus === "active"[\s\S]*stripeBalancePayoutsStatus === "active"/,
  "a Merchant account must have active card payments and Stripe Balance Payouts before it is marked ready");
assert.match(status, /payoutsActive: stripeBalancePayoutsStatus === "active"/);
assert.match(status, /stripeBalancePayoutsStatus/);
assert.doesNotMatch(status, /configuration\?\.recipient|stripe_transfers/,
  "Merchant payout readiness must not depend on Recipient transfer capabilities");
assert.match(checkout, /payoutsStatus !== "active"/,
  "checkout must fail closed until Stripe bank payouts are active");
assert.match(quote, /payoutsStatus !== "active"/,
  "quote must fail closed until Stripe bank payouts are active");
assert.match(checkout, /tester_tip_get_merchant_account/);
assert.match(checkout, /feesCollector !== "stripe"/,
  "production checkout must block accounts not using Stripe-managed pricing");
assert.match(checkout, /lossesCollector !== "stripe"/,
  "production checkout must block accounts without Stripe-covered negative balances");
assert.match(checkout, /dashboard !== "full"/,
  "production checkout must block accounts without the full Stripe dashboard");
assert.match(checkout, /if \(cardPaymentsStatus !== "active"\)/,
  "tips must remain blocked until the Merchant card_payments capability is active");
assert.match(checkout, /configuration\?\.merchant\?\.capabilities\?\.stripe_balance\?\.payouts\?\.status/,
  "direct-charge Merchant checkout must verify the Stripe Balance Payouts capability");
assert.doesNotMatch(checkout, /configuration\?\.recipient|stripe_transfers/,
  "direct-charge Merchant checkout must not check Recipient transfer capabilities");
assert.match(checkout, /sendTesterPayoutSetupEmail/,
  "testers who need setup must receive an email notification");
assert.match(quote, /notify_tester_tip_standard_account_required/);
assert.match(quote, /notify_tester_tip_payout_setup_required/);
assert.match(quote, /sendTesterPayoutSetupEmail/,
  "the initial quote attempt must notify testers because checkout is not reached when quoting is blocked");
assert.match(quote, /feesCollector !== "stripe"/,
  "the quote must reject accounts not configured for Stripe-managed pricing");
assert.match(quote, /if \(cardPaymentsStatus !== "active"\)/,
  "quote must require an active Merchant card_payments capability");
assert.match(quote, /configuration\?\.merchant\?\.capabilities\?\.stripe_balance\?\.payouts\?\.status/,
  "direct-charge Merchant quote must verify the Stripe Balance Payouts capability");
assert.doesNotMatch(quote, /configuration\?\.recipient|stripe_transfers/,
  "direct-charge Merchant quote must not check Recipient transfer capabilities");

assert.match(feedbackUsefulness, /currencyOnly: "1"/,
  "the private regional preview must discover currency through the authenticated quote API");
assert.match(feedbackUsefulness, /fetch\("\/api\/tester-tips\/quote\?" \+ quoteParams\.toString\(\)/,
  "the private regional preview must use the same quote endpoint as Send a tip");
assert.match(feedbackUsefulness, /if \(tipSelfTestQuoteOnly \|\| privateSandboxMode\)/,
  "the private preview must explicitly request the server-authorised self-test quote");
assert.match(feedbackUsefulness, /data\.pricingPreviewOnly !== true/,
  "the private regional preview must reject any non-preview quote response");
assert.match(feedbackUsefulness, /if \(privateSandboxMode \|\| tipSelfTestQuoteOnly\)/,
  "the private regional preview must hard-block checkout in its click handler");
assert.doesNotMatch(feedbackUsefulness, /playtested-preview\.onrender\.com\/api\/tester-tips\/sandbox\/checkout/,
  "the private preview must not rely on the obsolete external sandbox endpoint");

assert.match(migration, /standard_merchant_stripe_account_id/);
assert.match(migration, /standard_merchant_stripe_account_id IS NULL/,
  "saving a Standard mapping must not overwrite a different existing mapping");
assert.match(migration, /standard_merchant_account_id_uidx|standard_merchant_stripe_account_id_uidx/,
  "Standard account IDs must be unique");

console.log("PASS Stripe Standard onboarding route regressions: UI/server country parity, US/Canada availability, tester-only access, Stripe-managed fee/loss responsibility, immutable account country, stable account idempotency, Standard-only status and checkout gating.");
