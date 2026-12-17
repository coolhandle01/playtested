export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startCampaignCompletionEmailWorker } = await import("./scripts/workers/campaign-completion-email-worker.mjs");
  startCampaignCompletionEmailWorker();
  const { startDeveloperFeedbackEmailWorker } = await import("./scripts/workers/developer-feedback-email-worker.mjs");
  startDeveloperFeedbackEmailWorker();
  const { startGameApprovalEmailWorker } = await import("./scripts/workers/game-approval-email-worker.mjs");
  startGameApprovalEmailWorker();
  const { startSubmissionNeedsInfoEmailWorker } = await import("./scripts/workers/submission-needs-info-email-worker.mjs");
  startSubmissionNeedsInfoEmailWorker();
  const { startTesterStripeReonboardingEmailWorker } = await import("./scripts/workers/tester-stripe-reonboarding-email-worker.mjs");
  startTesterStripeReonboardingEmailWorker();
}
