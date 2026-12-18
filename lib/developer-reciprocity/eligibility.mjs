/**
 * A paid campaign unlock is appropriate only when reciprocity is the
 * remaining publication blocker. Listing admission, active campaigns,
 * first-free-campaign eligibility and unrelated restrictions must not be
 * bypassed or charged.
 */
export function canPurchaseReciprocityUnlock(eligibility) {
  if (!eligibility || typeof eligibility !== "object") return false;
  if (eligibility.has_active_playtest === true &&
      eligibility.active_playtest_status !== "draft") return false;

  const reason = typeof eligibility.tester_hub_reason === "string"
    ? eligibility.tester_hub_reason
    : "";
  return reason.startsWith("Reciprocity unlock required:") ||
    reason.startsWith("Free allowance used:") ||
    reason === "This canonical game is in its 30-day Free launch cooldown.";
}
