import assert from "node:assert/strict";
import {
  sendTesterStripeReonboardingEmail,
  testerStripeReonboardingEmailHtml,
  testerStripeReonboardingEmailText,
  TESTER_STRIPE_REONBOARDING_EMAIL_SUBJECT,
} from "../lib/tester-stripe-reonboarding-email.mjs";

const html = testerStripeReonboardingEmailHtml();
const text = testerStripeReonboardingEmailText();
assert.match( html, /PLAYTESTED<span[^>]*>_<\/span>/);
assert.match(html, /Tipping is back!/);
assert.match(html, /Canada, the USA and EEA countries/);
assert.match(html, /Account → Stripe Information/);
assert.match(html, /https:\/\/playtested\.co\.uk\/account#tester-payouts/);
assert.match(html, /support@playtested\.co\.uk/);
assert.match(html, /Playtested\.co\.uk/);
assert.match(html, /previously connected Stripe/);
assert.match(text, /Account > Stripe Information/);
assert.match(text, /Canada, the USA and EEA countries/);
assert.equal(TESTER_STRIPE_REONBOARDING_EMAIL_SUBJECT, "Tipping is back on Playtested – quick Stripe update");

const calls = [];
const result = await sendTesterStripeReonboardingEmail({
  env: {
    RESEND_API_KEY: "re_test_key",
    TRANSACTIONAL_EMAIL_FROM_EMAIL: "wrong@example.com",
    TRANSACTIONAL_EMAIL_FROM_NAME: "Wrong Sender",
  },
  recipient: "tester@example.com",
  testerId: "00000000-0000-4000-8000-000000000001",
  fetchImpl: async (url, options) => {
    calls.push({ url: String(url), options, payload: JSON.parse(options.body) });
    return {
      ok: true,
      status: 200,
      json: async () => ({ id: "resend-message-123" }),
    };
  },
});
assert.equal(result.kind, "sent");
assert.equal(result.providerMessageId, "resend-message-123");
assert.equal(calls.length, 1);
assert.equal(calls[0].url, "https://api.resend.com/emails");
assert.equal(calls[0].payload.from, "Playtested Support <support@playtested.co.uk>");
assert.deepEqual(calls[0].payload.to, ["tester@example.com"]);
assert.equal(calls[0].payload.subject, TESTER_STRIPE_REONBOARDING_EMAIL_SUBJECT);
assert.match(calls[0].payload.html, /Account → Stripe Information/);
assert.match(calls[0].payload.text, /Account > Stripe Information/);
assert.match(calls[0].options.headers["Idempotency-Key"], /^[0-9a-f-]{36}$/i);

let invalidSendCalled = false;
const invalid = await sendTesterStripeReonboardingEmail({
  env: { RESEND_API_KEY: "re_test_key" },
  recipient: "not-an-email",
  testerId: "00000000-0000-4000-8000-000000000002",
  fetchImpl: async () => {
    invalidSendCalled = true;
    throw new Error("Invalid recipients must never reach Resend.");
  },
});
assert.equal(invalid.kind, "failed");
assert.equal(invalidSendCalled, false);

console.log("Tester Stripe re-onboarding email template and Resend sender tests passed.");
