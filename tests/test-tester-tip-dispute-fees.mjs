import assert from "node:assert/strict";
import ts from "typescript";
import { readFile } from "node:fs/promises";

const source = await readFile(new URL("../lib/tester-tips/dispute-fees.ts", import.meta.url), "utf8");
const js = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const exports = {};
new Function("exports", js)(exports);
const assess = exports.assessStripeCounteredDisputeFee;
const base = {
  status: "lost",
  paymentMethodType: "card",
  submissionCount: 1,
  submissionMethod: "manual",
  hasEvidence: true,
  disputeIndexOnCharge: 0,
};

assert.deepEqual(assess(base), { eligible: true, reason: "fee_applies" });
assert.equal(assess({ ...base, paymentMethodType: "link" }).reason, "not_a_card_payment");
assert.equal(assess({ ...base, status: "warning_closed" }).reason, "warning_or_enquiry");
assert.equal(assess({ ...base, disputeIndexOnCharge: 2 }).reason, "third_or_later_dispute");
assert.equal(assess({ ...base, submissionCount: 0 }).reason, "evidence_not_submitted");
assert.equal(assess({ ...base, submissionMethod: "smart_disputes" }).reason, "smart_disputes");
assert.equal(assess({ ...base, hasEvidence: false }).reason, "no_evidence");
assert.equal(assess({ ...base, status: "won" }).reason, "fee_returned_won");
assert.equal(assess({ ...base, disputeIndexOnCharge: -1 }).reason, "third_or_later_dispute");
assert.equal(assess({ ...base, status: null }).reason, "warning_or_enquiry");
assert.equal(assess({ ...base, submissionCount: 1.5 }).reason, "evidence_not_submitted");

console.log("Stripe dispute countered-fee eligibility tests passed.");
