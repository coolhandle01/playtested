import { createClient } from "@supabase/supabase-js";
import { sendTesterStripeReonboardingEmail } from "../../lib/tester-stripe-reonboarding-email.mjs";

const TABLE = "tester_stripe_reonboarding_emails";
const MAX_EMAILS_PER_TICK = 25;
const POLL_INTERVAL_MS = 60_000;
const SEND_INTERVAL_MS = 1_100;

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export async function deliverOneTesterStripeReonboardingEmail({
  client,
  env = process.env,
  send = sendTesterStripeReonboardingEmail,
}) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - 20 * 60_000).toISOString();

  // Never blindly repeat a send after an interrupted in-flight request. Resend
  // may already have accepted it, so surface it for reconciliation instead.
  const { error: staleError } = await client.from(TABLE)
    .update({
      status: "unknown",
      last_error: "Worker stopped during an in-flight send; check Resend before retrying.",
      updated_at: now.toISOString(),
    })
    .eq("status", "sending")
    .lt("attempted_at", staleBefore);
  if (staleError) throw staleError;

  const { data: queued, error: queueError } = await client.from(TABLE)
    .select("id,tester_id,recipient,attempt_count")
    .eq("status", "pending")
    .or("next_attempt_at.is.null,next_attempt_at.lte." + now.toISOString())
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (queueError) throw queueError;
  if (!queued) return { kind: "empty" };

  const { data: claimed, error: claimError } = await client.from(TABLE)
    .update({
      status: "sending",
      attempt_count: Number(queued.attempt_count || 0) + 1,
      attempted_at: now.toISOString(),
      updated_at: now.toISOString(),
      last_error: null,
    })
    .eq("id", queued.id)
    .eq("status", "pending")
    .select("id,tester_id,recipient")
    .maybeSingle();
  if (claimError) throw claimError;
  if (!claimed) return { kind: "busy" };

  let result;
  try {
    result = await send({
      env,
      recipient: claimed.recipient,
      testerId: claimed.tester_id,
    });
  } catch {
    result = { kind: "unknown", error: "The Resend request failed unexpectedly; delivery outcome is unknown." };
  }

  const finishedAt = new Date().toISOString();
  const status = result.kind === "sent"
    ? "sent"
    : result.kind === "retry"
      ? "pending"
      : result.kind === "unknown"
        ? "unknown"
        : "failed";
  const nextAttemptAt = status === "pending"
    ? new Date(Date.now() + 15 * 60_000).toISOString()
    : null;

  const { error: finishError } = await client.from(TABLE)
    .update({
      status,
      provider_message_id: result.providerMessageId || null,
      sent_at: status === "sent" ? finishedAt : null,
      next_attempt_at: nextAttemptAt,
      last_error: result.error || null,
      updated_at: finishedAt,
    })
    .eq("id", claimed.id)
    .eq("status", "sending");
  if (finishError) throw finishError;

  return { kind: status, testerId: claimed.tester_id };
}

export function startTesterStripeReonboardingEmailWorker() {
  if (globalThis.__testerStripeReonboardingEmailWorker) return;

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey || !process.env.RESEND_API_KEY?.trim()) {
    console.warn("Tester Stripe re-onboarding email worker is disabled: Supabase service access or Resend is not configured.");
    return;
  }

  const client = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  globalThis.__testerStripeReonboardingEmailWorker = true;
  console.info("Tester Stripe re-onboarding email worker started; Resend sender is support@playtested.co.uk.");

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (let index = 0; index < MAX_EMAILS_PER_TICK; index += 1) {
        const result = await deliverOneTesterStripeReonboardingEmail({ client });
        if (result.kind === "empty" || result.kind === "busy") break;
        console.info("Tester Stripe re-onboarding email processed:", result.kind);
        if (result.kind !== "sent") {
          // Stop the batch on the first provider rejection, uncertain outcome
          // or retryable rate limit. A bad sender/configuration must not cause
          // the worker to fire the same failure at every remaining recipient.
          break;
        }
        await delay(SEND_INTERVAL_MS);
      }
    } catch (error) {
      console.error("Tester Stripe re-onboarding email worker error:", error instanceof Error ? error.message : "Unknown error");
    } finally {
      running = false;
    }
  };

  const timer = setInterval(() => { void tick(); }, POLL_INTERVAL_MS);
  timer.unref?.();
  void tick();
}
