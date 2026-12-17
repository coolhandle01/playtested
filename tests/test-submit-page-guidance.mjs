import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [page, layout, steps, pulse, pulseCopy, approvalMigration, approvalWorker] = await Promise.all([
  readFile("app/submit/page.tsx", "utf8"),
  readFile("app/submit/layout.tsx", "utf8"),
  readFile("app/submit/SubmitNextSteps.tsx", "utf8"),
  readFile("app/components/PulseAvailability.tsx", "utf8"),
  readFile("lib/pulse-availability.ts", "utf8"),
  readFile("supabase/migrations/20261211000736_game_approval_emails.sql", "utf8"),
  readFile("scripts/workers/game-approval-email-worker.mjs", "utf8"),
]);

const guidanceIndex = page.indexOf("<SubmitNextSteps />");
const detailsIndex = page.indexOf("1. Game details");
assert(guidanceIndex >= 0 && detailsIndex > guidanceIndex,
  "The guidance panel is rendered above the first Game details section");
assert.doesNotMatch(layout, /SubmitNextSteps/,
  "The layout does not render a second copy of the guidance panel");
assert.doesNotMatch(page, /What happens next\?/,
  "The old bottom-of-form guidance panel has been removed");

assert.match(steps, /Reviews can take up to 24 hours/);
assert.match(steps, /We’ll email you once your game has\s+been approved/);
assert.match(steps, /From submission to playtest/);

assert.match(
  steps,
  /mt-3 flex items-center gap-3 rounded-xl border border-\[#77f29b\]\/15/,
  "The approval notice aligns its icon and text on the same vertical centre line"
);
assert.match(
  steps,
  /inline-flex shrink-0 items-center justify-center leading-none text-\[#77f29b\]/,
  "The approval icon has no top offset and cannot shrink against the text"
);

assert.doesNotMatch(
  page,
  /<PulseAvailability\s*\/>/,
  "The unavailable technical-check panel is not rendered on the new-submission form"
);
assert.match(
  page,
  /<PulseAvailability\s+key=\{savedSubmissionId\}\s+submissionId=\{savedSubmissionId\}\s+automatic\s*\/>/,
  "Automatic technical checks remain available after a submission is saved"
);

assert.doesNotMatch(
  pulse,
  /Technical diagnostics do not approve a listing, certify AI use, guarantee safety or rate gameplay/,
  "The technical-diagnostics disclaimer is removed"
);
assert.match(
  pulseCopy,
  /if\(state==="disabled"\|\|state==="unavailable"\)return "";/,
  "The unavailable technical-check notice is suppressed"
);
assert.doesNotMatch(
  pulseCopy,
  /Automated technical checks are currently unavailable\. You can still submit your game/,
  "The unavailable-check notice copy is no longer exposed"
);

assert.match(
  approvalMigration,
  /if new\.status is distinct from 'Approved'/i,
  "Approval email queue only enqueues submissions marked Approved"
);
assert.match(
  approvalMigration,
  /after insert or update of status on public\.game_submissions/i,
  "Approval email queue is triggered when submission status changes"
);
assert.match(
  approvalWorker,
  /mode === "live"/,
  "The existing approval-email worker supports live delivery"
);

console.log("PASS submit-page guidance placement, 24-hour approval copy, removal of unavailable diagnostics messaging, retained post-submission checks, and existing live approval-email path.");
