// Outbound tester-tip notifications remain disabled until explicitly enabled by the owner.
// Keep this opt-in false in every environment during preparation and Sandbox verification.
export function testerTipNotificationsEnabled() {
  return process.env.PLAYTESTED_TESTER_TIP_NOTIFICATIONS_ENABLED === "true";
}
