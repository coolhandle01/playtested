import { sendTransactionalEmail } from "../transactional-email-api.mjs";
import { createZohoIdempotencyKey } from "../zoho-mail-api.mjs";
import { transactionalEmailFooterHtml } from "../transactional-email-footer.mjs";

export async function sendTesterPayoutSetupEmail({ admin, testerId, testId, gameTitle, hasLegacyAccount = false }) {
  try {
    const { data, error } = await admin.auth.admin.getUserById(testerId);
    if (error || !data.user?.email) return { kind: "failed", error: "Tester email address is unavailable." };
    const site = new URL(process.env.PLAYTESTED_SITE_URL || "https://playtested.co.uk");
    if (site.protocol !== "https:") return { kind: "failed", error: "Playtested site URL must use HTTPS." };
    const accountUrl = new URL("/account#tester-payouts", site).toString();
    const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    })[character] || character);
    const title = escapeHtml(gameTitle || "a game");
    const safeUrl = escapeHtml(accountUrl);
    const actionHeading = hasLegacyAccount ? "Re-onboard to receive your tip" : "Complete Stripe payout setup";
    const actionButton = hasLegacyAccount ? "Re-onboard Stripe payout account" : "Complete Stripe payout setup";
    const explanation = hasLegacyAccount
      ? "Your previous Playtested Stripe payout account cannot receive new tips. Please re-onboard through your Playtested account to connect and verify a new Stripe-managed payout account. Your existing Stripe account and previous tip records are preserved."
      : "Your new Playtested Stripe payout account is not yet ready. Please finish the Stripe verification steps in your Playtested account before you can receive tips.";
    const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;padding:28px;background:#f1f5f2;color:#18231d;font-family:Arial,Helvetica,sans-serif"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border:1px solid #dfe8e1;border-radius:14px;overflow:hidden"><tr><td style="background:#10241a;padding:25px 30px;color:#fff;font-size:23px;font-weight:800;letter-spacing:2px">PLAYTESTED<span style="color:#77f29b">_</span></td></tr><tr><td style="padding:30px"><p style="color:#278548;font-size:11px;font-weight:700;letter-spacing:1.5px">ACTION REQUIRED</p><h1 style="font-size:25px;line-height:1.25">${actionHeading}</h1><p style="font-size:15px;line-height:1.65">A developer has attempted to send you a tip for <strong>${title}</strong>, but your Stripe payout setup is not yet ready.</p><p style="font-size:15px;line-height:1.65">${escapeHtml(explanation)}</p><p style="font-size:15px;line-height:1.65">Your Playtested account, testing history and previous tip records will remain unchanged. You will be eligible to receive new tips once the new Stripe account is fully verified and ready.</p><p style="margin:25px 0"><a href="${safeUrl}" style="display:inline-block;padding:13px 20px;background:#278548;color:#fff;text-decoration:none;font-weight:700;border-radius:8px">${actionButton}</a></p><p style="font-size:13px;line-height:1.6;color:#66736a">If the button does not work, open <a href="${safeUrl}" style="color:#267844">your account settings</a> and find Tester rewards.</p></td></tr>${transactionalEmailFooterHtml()}</table></td></tr></table></body></html>`;
    const result = await sendTransactionalEmail({
      recipient: data.user.email,
      subject: hasLegacyAccount
        ? "Action required: Re-onboard to receive your Playtested tip"
        : "Action required: Complete your Playtested Stripe payout setup",
      html,
      text: `A developer has attempted to send you a tip for ${gameTitle || "a game"}, but your Stripe payout setup is not yet ready. ${explanation} Complete the setup in your Playtested account: ${accountUrl}. Your previous Playtested history and tip records remain unchanged. You can receive new tips once the new account is fully verified.`,
      idempotencyKey: createZohoIdempotencyKey(
        hasLegacyAccount ? "tester-tip-standard-reonboard-required-v2" : "tester-tip-standard-account-required",
        testId,
      ),
    });
    if (result.kind !== "sent") {
      console.warn("Tester tip payout setup email was not confirmed as sent.", { testId, outcome: result.kind });
    }
    return result;
  } catch {
    console.warn("Tester tip payout setup email could not be attempted.", { testId });
    return { kind: "failed", error: "Tester payout setup email could not be sent." };
  }
}
