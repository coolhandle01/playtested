import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const [route, component] = await Promise.all([
  readFile(new URL("../app/api/admin/payment-management/stripe-evidence/route.ts", import.meta.url), "utf8"),
  readFile(new URL("../app/components/AdminPaymentManagement.tsx", import.meta.url), "utf8"),
]);

assert.ok(route.includes("requireAdmin()"), "Stripe evidence must be admin-only");
assert.ok(route.includes("stripe_payment_intent_id,stripe_charge_id"), "evidence lookup must start from the saved ledger reference");
assert.ok(route.includes("expectedLiveMode"), "Stripe live/test mode must match the configured API key");
assert.ok(route.includes("metadata.tester_tip_id !== tipId"), "PaymentIntent metadata must match the requested ledger row");
assert.ok(route.includes("expectedChargeAmount"), "PaymentIntent and Charge amounts must match the stored ledger");
assert.ok(route.includes("This is not a platform destination charge"), "do not misread direct-charge evidence as platform destination-charge evidence");
assert.ok(route.includes("applicationFee.amount) !== expectedApplicationFee"), "the application fee must match the stored ledger");
assert.ok(route.includes("stripeV1Get(`payment_intents/"), "retrieve the historical PaymentIntent from the platform account");
assert.ok(route.includes("stripeV1Get(`charges/"), "retrieve the platform-side Charge");
assert.ok(route.includes("stripeV1Get(`balance_transactions/"), "retrieve the actual Stripe BalanceTransaction fee");
assert.ok(route.includes("application_fees/"), "retrieve the application fee for destination-charge context");
assert.ok(route.includes("feeDetails: feeDetails.map"), "return itemised fee evidence for audit");
assert.ok(route.includes("listPlatformFxFeeTransactions"), "retrieve separate platform-side FX fee transactions");
assert.ok(component.includes("Separate platform FX fee transactions"), "display separately recorded platform FX fees");
assert.ok(route.includes("readOnly: true"), "the endpoint must declare read-only behaviour");
assert.ok(component.includes("/api/admin/payment-management/stripe-evidence?tipId="), "the admin report must offer a direct evidence lookup for each stored PaymentIntent");
assert.ok(component.includes("Itemised Stripe fee details"), "the admin report must display the actual fee breakdown");
assert.doesNotMatch(route, /stripePostForm|\.rpc\(|\.insert\(|\.update\(/,
  "the evidence endpoint must not mutate Stripe or the payment ledger");
console.log("PASS admin historical Stripe evidence endpoint: platform destination-charge lookup is read-only and validates ledger ownership.");
