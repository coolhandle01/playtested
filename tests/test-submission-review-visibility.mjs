import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const developerPage = readFileSync("app/my-submissions/page.tsx", "utf8");
const adminPage = readFileSync("app/admin/submissions/page.tsx", "utf8");

const submissionSelect = developerPage.match(
  /from\("game_submissions"\)\s*\.select\("([^"]+)"\)/
)?.[1] ?? "";

for (const field of [
  "developer_name", "description", "game_link", "steam_url",
  "image_url", "ai_type", "ai_areas", "ai_explanation",
  "evidence_link", "release_status", "release_date", "platform",
]) {
  assert.ok(submissionSelect.split(",").map(value => value.trim()).includes(field),
    `My Submissions must load ${field} before calculating completeness`);
}

assert.match(developerPage, /missingCount:submissionIssues\(game as unknown as Record<string,unknown>,game\.title\)\.length/);
assert.match(adminPage, /Release status/);
assert.match(adminPage, /Release date/);
assert.match(adminPage, /selectedSubmission\.releaseStatus/);
assert.match(adminPage, /selectedSubmission\.releaseDate/);
assert.match(adminPage, /<SubmissionScreenshotReview/);
assert.match(adminPage, /from\("game_screenshots"\)/);
assert.match(adminPage, /screenshotUrl\(submissionId, screenshot, true\)/);
assert.match(adminPage, /screenshotUrl\(submissionId, screenshot\)/);

console.log("Submission completeness loads the complete stored fields, and admin review displays release details and private gameplay screenshots.");
