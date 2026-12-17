import { sendResendEmail } from "./transactional-email-api.mjs";
import { createZohoIdempotencyKey } from "./zoho-mail-api.mjs";

export const TESTER_STRIPE_REONBOARDING_EMAIL_SUBJECT =
  "Tipping is back on Playtested – quick Stripe update";

const ACCOUNT_URL = "https://playtested.co.uk/account#tester-payouts";

export function testerStripeReonboardingEmailHtml({
  accountUrl = ACCOUNT_URL,
} = {}) {
  const safeUrl = String(accountUrl).replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[character]);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    @media screen and (max-width:640px) {
      .email-shell { padding:12px!important }
      .email-card { width:100%!important }
      .email-content { padding:25px 20px!important }
      .email-cta { display:block!important;text-align:center!important }
    }
  </style>
</head>
<body style="margin:0;padding:0;background:#f1f5f2;color:#18231d;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f1f5f2">
    <tr><td class="email-shell" align="center" style="padding:36px 16px">
      <table role="presentation" class="email-card" width="600" cellspacing="0" cellpadding="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border:1px solid #dfe8e1;border-radius:16px;overflow:hidden">
        <tr><td style="background:#10241a;padding:28px 36px 26px">
          <div style="font-size:25px;font-weight:800;letter-spacing:2px;color:#ffffff">PLAYTESTED<span style="color:#77f29b">_</span></div>
          <div style="margin-top:8px;color:#b9c9bd;font-size:11px;font-weight:700;letter-spacing:2px">FIND THE GEMS. SKIP THE SLOP.</div>
        </td></tr>
        <tr><td class="email-content" style="padding:34px 36px 32px">
          <div style="margin:0 0 12px;color:#278548;font-size:11px;font-weight:700;letter-spacing:1.5px">TESTER PAYOUT UPDATE</div>
          <h1 style="margin:0 0 17px;color:#14251b;font-size:29px;line-height:1.2">Tipping is back!</h1>
          <p style="margin:0 0 14px;color:#26352b;font-size:16px;line-height:1.65">Thanks for bearing with us, and we're sorry for the delay and earlier issues with tester payouts.</p>
          <p style="margin:0 0 16px;color:#56645a;font-size:15px;line-height:1.65">We've restored tipping and expanded support to <strong>Canada, the USA and EEA countries</strong>, alongside the UK.</p>
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:22px 0 24px;background:#edf8f0;border:1px solid #d1ead8;border-radius:12px">
            <tr><td style="padding:19px 20px">
              <h2 style="margin:0 0 8px;color:#173522;font-size:18px">One quick step to receive tips</h2>
              <p style="margin:0;color:#405047;font-size:14px;line-height:1.65">As you previously connected Stripe on Playtested, please sign in and go to <strong>Account → Stripe Information</strong> to complete the quick Stripe re-onboarding.</p>
            </td></tr>
          </table>
          <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px">
            <tr><td bgcolor="#278548" style="border-radius:9px">
              <a class="email-cta" href="${safeUrl}" style="display:inline-block;padding:14px 21px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:700;border-radius:9px">Update Stripe information &rarr;</a>
            </td></tr>
          </table>
          <p style="margin:0;color:#647168;font-size:14px;line-height:1.65">If you have any questions or run into trouble, just reply to this email or contact us at <a href="mailto:support@playtested.co.uk" style="color:#267844;text-decoration:underline">support@playtested.co.uk</a>.</p>
          <p style="margin:20px 0 0;color:#26352b;font-size:14px;line-height:1.6">Thanks again for your patience,<br><strong>Playtested Support</strong></p>
        </td></tr>
        <tr><td style="background:#f7faf8;border-top:1px solid #e4ebe6;padding:20px 34px;color:#77837a;font-size:12px;line-height:1.7">
          <strong style="color:#46554b">Questions?</strong> Email us at <a href="mailto:support@playtested.co.uk" style="color:#267844;text-decoration:underline">support@playtested.co.uk</a>.<br>
          <a href="https://playtested.co.uk" style="color:#267844;font-weight:700;text-decoration:underline">Playtested.co.uk</a><br>
          <span style="display:inline-block;margin-top:8px;color:#77837a">You're receiving this account update because you previously connected Stripe to your Playtested tester account. This is a service email, not a marketing subscription.</span>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

export function testerStripeReonboardingEmailText({
  accountUrl = ACCOUNT_URL,
} = {}) {
  return [
    "Tipping is back on Playtested!",
    "",
    "Thanks for bearing with us, and we're sorry for the delay and earlier issues with tester payouts.",
    "",
    "We've restored tipping and expanded support to Canada, the USA and EEA countries, alongside the UK.",
    "",
    "As you previously connected Stripe on Playtested, please sign in and go to Account > Stripe Information to complete the quick Stripe re-onboarding.",
    "",
    "Update Stripe information: " + accountUrl,
    "",
    "If you have any questions or run into trouble, reply to this email or contact support@playtested.co.uk.",
    "",
    "Thanks again for your patience,",
    "Playtested Support",
    "",
    "You're receiving this account update because you previously connected Stripe to your Playtested tester account. This is a service email, not a marketing subscription.",
  ].join("\n");
}

export async function sendTesterStripeReonboardingEmail({
  env = process.env,
  recipient,
  testerId,
  fetchImpl = fetch,
}) {
  if (typeof testerId !== "string" || !testerId.trim()) {
    return { kind: "failed", error: "A tester identity is required." };
  }
  if (typeof recipient !== "string" ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient.trim()) ||
      recipient.length > 254) {
    return { kind: "failed", error: "The tester email address is invalid." };
  }

  return sendResendEmail({
    env: {
      ...env,
      TRANSACTIONAL_EMAIL_FROM_EMAIL: "support@playtested.co.uk",
      TRANSACTIONAL_EMAIL_FROM_NAME: "Playtested Support",
    },
    recipient: recipient.trim(),
    subject: TESTER_STRIPE_REONBOARDING_EMAIL_SUBJECT,
    html: testerStripeReonboardingEmailHtml(),
    text: testerStripeReonboardingEmailText(),
    idempotencyKey: createZohoIdempotencyKey("tester-stripe-reonboarding", testerId.trim()),
    fetchImpl,
  });
}
