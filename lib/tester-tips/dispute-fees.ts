export type StripeCounteredDisputeFeeInput = {
  status: string;
  paymentMethodType: string | null;
  submissionCount: number;
  submissionMethod: string | null;
  hasEvidence: boolean;
  disputeIndexOnCharge: number;
};

export type StripeCounteredDisputeFeeAssessment = {
  eligible: boolean;
  reason:
    | "not_a_card_payment"
    | "warning_or_enquiry"
    | "third_or_later_dispute"
    | "evidence_not_submitted"
    | "smart_disputes"
    | "no_evidence"
    | "fee_returned_won"
    | "fee_applies";
};

/**
 * Mirrors Stripe's published countered-fee criteria.
 * disputeIndexOnCharge is zero-based and must come from disputes sorted by
 * created timestamp, oldest first. This assesses fee eligibility only; it
 * deliberately does not estimate or invent the negotiated fee amount.
 */
export function assessStripeCounteredDisputeFee(
  input: StripeCounteredDisputeFeeInput,
): StripeCounteredDisputeFeeAssessment {
  if (input.paymentMethodType !== "card") {
    return { eligible: false, reason: "not_a_card_payment" };
  }
  if (typeof input.status !== "string" || input.status.startsWith("warning")) {
    return { eligible: false, reason: "warning_or_enquiry" };
  }
  if (!Number.isSafeInteger(input.disputeIndexOnCharge) ||
      input.disputeIndexOnCharge < 0 || input.disputeIndexOnCharge > 1) {
    return { eligible: false, reason: "third_or_later_dispute" };
  }
  if (!Number.isSafeInteger(input.submissionCount) || input.submissionCount <= 0) {
    return { eligible: false, reason: "evidence_not_submitted" };
  }
  if (input.submissionMethod === "smart_disputes") {
    return { eligible: false, reason: "smart_disputes" };
  }
  if (!input.hasEvidence) {
    return { eligible: false, reason: "no_evidence" };
  }
  if (input.status === "won") {
    return { eligible: false, reason: "fee_returned_won" };
  }
  return { eligible: true, reason: "fee_applies" };
}
