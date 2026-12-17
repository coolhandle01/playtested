type JsonRecord = Record<string, unknown>;

const asRecord = (value: unknown): JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as JsonRecord
    : {};

/**
 * Accounts v2 requirements are entries, not the Accounts v1 currently_due
 * string array. Only entries awaiting action from the user and not deferred
 * until eventually due should be reported as outstanding onboarding actions.
 * Return null when Stripe did not include the expected requirements structure.
 */
export function getStripeAccountUserRequirementsDue(account: unknown): string[] | null {
  const record = asRecord(account);
  const requirements = asRecord(record.requirements);
  if (!Array.isArray(requirements.entries)) return null;

  return requirements.entries.flatMap((value) => {
    const entry = asRecord(value);
    if (entry.awaiting_action_from !== "user") return [];
    const minimumDeadline = asRecord(entry.minimum_deadline);
    if (minimumDeadline.status === "eventually_due") return [];
    return [typeof entry.description === "string" && entry.description.trim()
      ? entry.description
      : "unspecified_requirement"];
  });
}
