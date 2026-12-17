import { NextResponse } from "next/server";
import { createAdminClient, stripeV1Get, stripePostForm, verifyStripeWebhook } from "@/lib/tester-tips/server";
import {
  availableApplicationFeeRefund,
  calculateProcessingAllowanceReconciliationWithMinimum,
  convertBalanceFeeToChargeMinorUnits,
  extractStripeFeeComponents,
} from "@/lib/tester-tips/processing-fee";
import { assessStripeCounteredDisputeFee } from "@/lib/tester-tips/dispute-fees";
import { readTesterTipSettlementCurrencySnapshot } from "@/lib/tester-tips/settlement-currency";

type JsonRecord = Record<string, unknown>;
function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripeId(value: unknown): string | null {
  if (typeof value === "string") return value;
  return isRecord(value) && typeof value.id === "string" ? value.id : null;
}

async function listApplicationFeeRefunds(feeId: string) {
  const refunds: JsonRecord[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams({ limit: "100" });
    if (startingAfter) query.set("starting_after", startingAfter);
    const result = await stripeV1Get(`application_fees/${encodeURIComponent(feeId)}/refunds?${query.toString()}`);
    const rows = Array.isArray(result.data) ? result.data.filter(isRecord) : [];
    refunds.push(...rows);
    if (result.has_more !== true) return refunds;
    if (rows.length === 0) {
      throw new Error("Stripe application-fee refund pagination returned an empty page while more refunds remain.");
    }
    const lastId = rows[rows.length - 1].id;
    if (typeof lastId !== "string" || lastId === startingAfter) {
      throw new Error("Stripe application-fee refund pagination could not advance.");
    }
    startingAfter = lastId;
  }
  throw new Error("Stripe application-fee refund history exceeded the reconciliation limit.");
}

async function markPlatformFeeSettlementManualReview(
  tipId: string,
  admin: ReturnType<typeof createAdminClient>,
  reason: string,
  additionalFields: Record<string, unknown> = {},
) {
  const { error } = await admin.schema("playtested_studios").from("tester_tips")
    .update({
      ...additionalFields,
      platform_fee_settlement_status: "manual_review",
      platform_fee_settlement_reason: reason.slice(0, 500),
    })
    .eq("id", tipId);
  if (error) throw error;
}

async function reconcileTesterTipPlatformFeeSettlement(
  tipId: string,
  feeId: string,
  admin: ReturnType<typeof createAdminClient>,
) {
  const { data: ledger, error: ledgerError } = await admin.schema("playtested_studios")
    .from("tester_tips")
    .select("currency")
    .eq("id", tipId)
    .maybeSingle();
  if (ledgerError) throw ledgerError;
  if (!ledger || typeof ledger.currency !== "string" || !/^[a-z]{3}$/.test(ledger.currency)) {
    await markPlatformFeeSettlementManualReview(tipId, admin, "The tester-tip ledger currency is missing or invalid.");
    return;
  }

  const applicationFee = await stripeV1Get(`application_fees/${encodeURIComponent(feeId)}`);
  const applicationFeeCurrency = typeof applicationFee.currency === "string"
    ? applicationFee.currency.toLowerCase() : "";
  if (applicationFeeCurrency !== ledger.currency) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin, "The platform ApplicationFee currency does not match the saved tester-tip currency.",
    );
    return;
  }

  const baseBalanceTransactionId = stripeId(applicationFee.balance_transaction);
  if (!baseBalanceTransactionId) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin, "Stripe has not supplied the platform ApplicationFee BalanceTransaction.",
    );
    return;
  }
  const baseBalance = await stripeV1Get(
    `balance_transactions/${encodeURIComponent(baseBalanceTransactionId)}`,
  );
  const readBalanceTransaction = (
    value: JsonRecord,
    expectedType: string,
    expectedSource: string,
    expectedSign: "positive" | "negative",
  ) => {
    const id = typeof value.id === "string" ? value.id : "";
    const amount = Number(value.amount);
    const fee = Number(value.fee);
    const net = Number(value.net);
    const currency = typeof value.currency === "string" ? value.currency.toLowerCase() : "";
    const type = typeof value.type === "string" ? value.type : "";
    const source = stripeId(value.source);
    const feeDetails = Array.isArray(value.fee_details) ? value.fee_details.filter(isRecord) : [];
    const allowedFeeTypes = new Set([
      "application_fee", "payment_method_passthrough_fee", "stripe_fee", "tax",
    ]);
    const feeDetailsKnown = feeDetails.every(detail =>
      typeof detail.type === "string" && allowedFeeTypes.has(detail.type) &&
      Number.isSafeInteger(Number(detail.amount)) && Number(detail.amount) >= 0 &&
      typeof detail.currency === "string" && /^[a-z]{3}$/.test(detail.currency.toLowerCase()) &&
      detail.currency.toLowerCase() === currency,
    );
    const feeDetailsTotal = feeDetails.reduce((total, detail) => total + Number(detail.amount), 0);
    const valid = Boolean(id) && type === expectedType && source === expectedSource &&
      /^[a-z]{3}$/.test(currency) &&
      [amount, fee, net].every(Number.isSafeInteger) && fee >= 0 &&
      net === amount - fee && feeDetailsKnown &&
      (fee === 0 || feeDetailsTotal === fee) &&
      (expectedSign === "positive" ? amount > 0 && net > 0 : amount < 0 && net < 0);
    return valid ? {
      id, amount, fee, net, currency,
      exchangeRate: typeof value.exchange_rate === "number" && Number.isFinite(value.exchange_rate)
        ? value.exchange_rate : null,
      feeDetails,
    } : null;
  };

  const base = readBalanceTransaction(baseBalance, "application_fee", feeId, "positive");
  if (!base) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin, "The platform ApplicationFee BalanceTransaction has inconsistent type, source, amount, fee or net evidence.",
      { platform_fee_balance_transaction_id: baseBalanceTransactionId },
    );
    return;
  }

  const feeRefunds = await listApplicationFeeRefunds(feeId);
  const applicationFeeAmountRefunded = Number(applicationFee.amount_refunded ?? 0);
  if (!Number.isSafeInteger(applicationFeeAmountRefunded) || applicationFeeAmountRefunded < 0) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin, "Stripe returned an invalid ApplicationFee refunded total.",
      { platform_fee_balance_transaction_id: base.id },
    );
    return;
  }

  const refundEntries: JsonRecord[] = [];
  let refundedFeeAmount = 0;
  let refundNetTotal = 0;
  for (const refund of feeRefunds) {
    const refundStatus = typeof refund.status === "string" ? refund.status : "succeeded";
    if (refundStatus === "pending") {
      await markPlatformFeeSettlementManualReview(
        tipId, admin, "An ApplicationFee refund is still pending Stripe settlement.",
        { platform_fee_balance_transaction_id: base.id },
      );
      return;
    }
    if (refundStatus === "failed" || refundStatus === "canceled") continue;
    if (refundStatus !== "succeeded") {
      await markPlatformFeeSettlementManualReview(
        tipId, admin, "Stripe returned an unrecognised ApplicationFee refund status.",
        { platform_fee_balance_transaction_id: base.id },
      );
      return;
    }
    const refundId = typeof refund.id === "string" ? refund.id : "";
    const refundAmount = Number(refund.amount);
    const refundCurrency = typeof refund.currency === "string" ? refund.currency.toLowerCase() : "";
    const refundBalanceId = stripeId(refund.balance_transaction);
    if (!refundId || !Number.isSafeInteger(refundAmount) || refundAmount <= 0 ||
        refundCurrency !== applicationFeeCurrency || !refundBalanceId) {
      await markPlatformFeeSettlementManualReview(
        tipId, admin, "A succeeded ApplicationFee refund is missing a valid amount, currency or BalanceTransaction.",
        { platform_fee_balance_transaction_id: base.id },
      );
      return;
    }
    const refundBalance = await stripeV1Get(
      `balance_transactions/${encodeURIComponent(refundBalanceId)}`,
    );
    const refundEntry = readBalanceTransaction(refundBalance, "application_fee_refund", refundId, "negative");
    if (!refundEntry) {
      await markPlatformFeeSettlementManualReview(
        tipId, admin, "An ApplicationFee refund BalanceTransaction has inconsistent type, source, amount, fee or net evidence.",
        { platform_fee_balance_transaction_id: base.id },
      );
      return;
    }
    refundedFeeAmount += refundAmount;
    refundNetTotal += refundEntry.net;
    refundEntries.push({
      transaction_kind: "application_fee_refund",
      refund_id: refundId,
      balance_transaction_id: refundEntry.id,
      amount_minor: refundEntry.amount,
      fee_minor: refundEntry.fee,
      net_minor: refundEntry.net,
      currency: refundEntry.currency,
      exchange_rate: refundEntry.exchangeRate,
      fee_details: refundEntry.feeDetails,
    });
  }
  if (!Number.isSafeInteger(refundedFeeAmount) || refundedFeeAmount !== applicationFeeAmountRefunded) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin, "The listed succeeded ApplicationFee refunds do not reconcile to Stripe's amount_refunded total.",
      { platform_fee_balance_transaction_id: base.id },
    );
    return;
  }

  // Stripe can record a separate FX-fee BalanceTransaction against the
  // original ApplicationFee or an individual ApplicationFee refund. Query
  // every source independently so refund conversion costs are not omitted.
  let fxNetTotal = 0;
  const fxEntries: JsonRecord[] = [];
  const fxSources = [feeId, ...refundEntries.map(entry => String(entry.refund_id))];
  const seenFxBalanceTransactions = new Set<string>();
  for (const sourceId of fxSources) {
    let startingAfter: string | null = null;
    let sourceComplete = false;
    for (let page = 0; page < 100; page += 1) {
      const fxQuery = new URLSearchParams({
        source: sourceId,
        type: "stripe_fx_fee",
        limit: "100",
      });
      if (startingAfter) fxQuery.set("starting_after", startingAfter);
      const fxResult = await stripeV1Get(`balance_transactions?${fxQuery.toString()}`);
      const fxRows = Array.isArray(fxResult.data) ? fxResult.data.filter(isRecord) : [];
      for (const row of fxRows) {
        const entry = readBalanceTransaction(row, "stripe_fx_fee", sourceId, "negative");
        if (!entry || seenFxBalanceTransactions.has(entry.id)) {
          await markPlatformFeeSettlementManualReview(
            tipId, admin, "A platform or refund FX-fee BalanceTransaction has inconsistent or duplicate source, type, amount, fee or net evidence.",
            { platform_fee_balance_transaction_id: base.id },
          );
          return;
        }
        seenFxBalanceTransactions.add(entry.id);
        fxNetTotal += entry.net;
        fxEntries.push({
          transaction_kind: "platform_fx_fee",
          source_id: sourceId,
          balance_transaction_id: entry.id,
          amount_minor: entry.amount,
          fee_minor: entry.fee,
          net_minor: entry.net,
          currency: entry.currency,
          exchange_rate: entry.exchangeRate,
          fee_details: entry.feeDetails,
        });
      }
      if (fxResult.has_more !== true) {
        sourceComplete = true;
        break;
      }
      const lastId = fxRows[fxRows.length - 1]?.id;
      if (typeof lastId !== "string" || lastId === startingAfter || fxRows.length === 0) break;
      startingAfter = lastId;
    }
    if (!sourceComplete) {
      await markPlatformFeeSettlementManualReview(
        tipId, admin, "Stripe platform FX-fee pagination did not complete for every ApplicationFee and refund source.",
        { platform_fee_balance_transaction_id: base.id },
      );
      return;
    }
  }

  const allEntries = [base, ...refundEntries.map(entry => ({
    currency: entry.currency,
  })), ...fxEntries.map(entry => ({ currency: entry.currency }))];
  if (allEntries.some(entry => entry.currency !== "gbp")) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin,
      "The platform ApplicationFee or refund BalanceTransactions are not all expressed in GBP, so the actual GBP retained margin cannot be verified.",
      {
        platform_fee_balance_transaction_id: base.id,
        platform_fee_settlement_currency: base.currency,
        platform_fee_settlement_amount_minor: base.amount,
        platform_fee_settlement_fee_minor: base.fee,
        platform_fee_settlement_net_minor: base.net,
        platform_fee_settlement_exchange_rate: base.exchangeRate,
        platform_fee_settlement_fee_details: base.feeDetails,
        platform_fee_refund_balance_transactions: [...refundEntries, ...fxEntries],
      },
    );
    return;
  }

  const platformNetGbpMinor = base.net + refundNetTotal + fxNetTotal;
  if (!Number.isSafeInteger(platformNetGbpMinor)) {
    await markPlatformFeeSettlementManualReview(
      tipId, admin, "The platform GBP net calculation exceeded the supported integer range.",
      { platform_fee_balance_transaction_id: base.id },
    );
    return;
  }
  const isRetainedMinimumMet = platformNetGbpMinor >= 100;
  const { error: auditError } = await admin.schema("playtested_studios").from("tester_tips")
    .update({
      platform_fee_balance_transaction_id: base.id,
      platform_fee_settlement_currency: "gbp",
      platform_fee_settlement_amount_minor: base.amount,
      platform_fee_settlement_fee_minor: base.fee,
      platform_fee_settlement_net_minor: base.net,
      platform_fee_settlement_exchange_rate: base.exchangeRate,
      platform_fee_settlement_fee_details: base.feeDetails,
      platform_fee_refund_balance_transactions: [...refundEntries, ...fxEntries],
      platform_fee_net_gbp_minor: platformNetGbpMinor,
      platform_fee_settlement_status: isRetainedMinimumMet ? "reconciled" : "manual_review",
      platform_fee_settlement_reason: isRetainedMinimumMet
        ? null : "Actual platform net after all ApplicationFee refunds and FX fees is below £1.00.",
    })
    .eq("id", tipId);
  if (auditError) throw auditError;
}

async function listChargeRefunds(chargeId: string, connectedAccountId?: string) {
  const refunds: JsonRecord[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams({ limit: "100" });
    if (startingAfter) query.set("starting_after", startingAfter);
    const result = await stripeV1Get(
      `charges/${encodeURIComponent(chargeId)}/refunds?${query.toString()}`,
      connectedAccountId,
    );
    const rows = Array.isArray(result.data) ? result.data.filter(isRecord) : [];
    refunds.push(...rows);
    if (result.has_more !== true || rows.length === 0) return refunds;
    const lastId = rows[rows.length - 1].id;
    if (typeof lastId !== "string" || lastId === startingAfter) {
      throw new Error("Stripe charge refund pagination could not advance.");
    }
    startingAfter = lastId;
  }
  throw new Error("Stripe charge refund history exceeded the reconciliation limit.");
}

async function listChargeFxFeeTransactions(chargeId: string, connectedAccountId: string) {
  const transactions: JsonRecord[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams({ source: chargeId, type: "stripe_fx_fee", limit: "100" });
    if (startingAfter) query.set("starting_after", startingAfter);
    const result = await stripeV1Get(`balance_transactions?${query.toString()}`, connectedAccountId);
    const rows = Array.isArray(result.data) ? result.data.filter(isRecord) : [];
    transactions.push(...rows);
    if (result.has_more !== true || rows.length === 0) return transactions;
    const lastId = rows[rows.length - 1].id;
    if (typeof lastId !== "string" || lastId === startingAfter) {
      throw new Error("Stripe FX-fee transaction pagination could not advance.");
    }
    startingAfter = lastId;
  }
  throw new Error("Stripe FX-fee transaction history exceeded the reconciliation limit.");
}

async function listChargeDisputes(chargeId: string, connectedAccountId?: string) {
  const disputes: JsonRecord[] = [];
  let startingAfter: string | null = null;
  for (let page = 0; page < 100; page += 1) {
    const query = new URLSearchParams({ charge: chargeId, limit: "100" });
    if (startingAfter) query.set("starting_after", startingAfter);
    const result = await stripeV1Get(`disputes?${query.toString()}`, connectedAccountId);
    const rows = Array.isArray(result.data) ? result.data.filter(isRecord) : [];
    disputes.push(...rows);
    if (result.has_more !== true || rows.length === 0) return disputes;
    const lastId = rows[rows.length - 1].id;
    if (typeof lastId !== "string" || lastId === startingAfter) {
      throw new Error("Stripe dispute pagination could not advance.");
    }
    startingAfter = lastId;
  }
  throw new Error("Stripe dispute history exceeded the reconciliation limit.");
}

async function reconcileTesterTipApplicationFee(eventObject: JsonRecord, admin: ReturnType<typeof createAdminClient>) {
  const feeId = typeof eventObject.id === "string" ? eventObject.id : null;
  const chargeId = stripeId(eventObject.charge);
  const connectedAccountId = stripeId(eventObject.account);
  if (!feeId || !chargeId || !connectedAccountId) {
    throw new Error("Application fee event is missing its fee, charge or connected account reference.");
  }

  // Direct charges/refunds belong to the connected account. Application fees
  // and their refunds belong to the platform account.
  const charge = await stripeV1Get(`charges/${encodeURIComponent(chargeId)}`, connectedAccountId);

  const paymentIntentId = stripeId(charge.payment_intent);
  const balanceTransactionId = stripeId(charge.balance_transaction);
  if (!paymentIntentId || !balanceTransactionId) {
    throw new Error("The connected-account charge is missing its PaymentIntent or balance transaction.");
  }
  const paymentIntent = await stripeV1Get(`payment_intents/${encodeURIComponent(paymentIntentId)}`, connectedAccountId);
  const paymentMetadata = isRecord(paymentIntent.metadata) ? paymentIntent.metadata : {};
  const tipId = typeof paymentMetadata.tester_tip_id === "string" ? paymentMetadata.tester_tip_id : null;
  if (!tipId) throw new Error("The PaymentIntent is not linked to a tester tip.");

  // The issuing country is authoritative only when returned by Stripe on the
  // connected-account Charge. Never substitute the tester's payout country or
  // a country selected in the private test UI.
  const paymentMethodDetails = isRecord(charge.payment_method_details) ? charge.payment_method_details : {};
  const cardDetails = isRecord(paymentMethodDetails.card) ? paymentMethodDetails.card : {};
  const cardIssuingCountry = typeof cardDetails.country === "string"
    ? cardDetails.country.toUpperCase() : "";
  if (/^[A-Z]{2}$/.test(cardIssuingCountry)) {
    const { error: countryError } = await admin.rpc("tester_tip_record_card_issuing_country", {
      p_tip_id: tipId,
      p_card_issuing_country: cardIssuingCountry,
    });
    if (countryError) throw countryError;
  }

  const balance = await stripeV1Get(`balance_transactions/${encodeURIComponent(balanceTransactionId)}`, connectedAccountId);
  const fxFeeTransactions = await listChargeFxFeeTransactions(chargeId, connectedAccountId);
  const settlementCurrency = typeof balance.currency === "string" ? balance.currency.toLowerCase() : "";
  const chargeCurrency = typeof charge.currency === "string" ? charge.currency.toLowerCase() : "";
  const settlementFee = Number(balance.fee);
  if (!settlementCurrency || !chargeCurrency || !Number.isSafeInteger(settlementFee) || settlementFee < 0) {
    throw new Error("Stripe omitted a valid balance-transaction fee or currency.");
  }
  const feeDetails = Array.isArray(balance.fee_details) ? balance.fee_details.filter(isRecord) : [];
  const feeComponents = extractStripeFeeComponents(feeDetails, settlementCurrency, settlementFee);
  const actualProcessingFeePence = convertBalanceFeeToChargeMinorUnits(
    feeComponents.processingFeeSettlementMinor, settlementCurrency, chargeCurrency, balance.exchange_rate,
  );
  const actualFxFeePence = convertBalanceFeeToChargeMinorUnits(
    feeComponents.fxFeeSettlementMinor, settlementCurrency, chargeCurrency, balance.exchange_rate,
  );
  const actualTotalCostPence = actualProcessingFeePence + actualFxFeePence;

  const { data: tipLedger, error: tipLedgerError } = await admin
    .schema("playtested_studios")
    .from("tester_tips")
    .select("processing_fee_allowance_pence,platform_fee_pence,application_fee_amount_pence,total_amount_pence,currency,minimum_platform_retained_minor,fee_rules_snapshot")
    .eq("id", tipId)
    .maybeSingle();
  if (tipLedgerError) throw tipLedgerError;
  if (!tipLedger) throw new Error("Tester tip ledger row was not found for processing-fee reconciliation.");
  let expectedSettlementCurrency = "";
  try {
    expectedSettlementCurrency = readTesterTipSettlementCurrencySnapshot(tipLedger.fee_rules_snapshot);
  } catch {
    // Legacy or malformed quotes are never eligible for automatic reimbursement.
  }
  const allowancePence = Number(tipLedger.processing_fee_allowance_pence ?? 0);
  const platformFeePence = Number(tipLedger.platform_fee_pence ?? 0);
  const ledgerCurrency = typeof tipLedger.currency === "string"
    ? tipLedger.currency.trim().toLowerCase() : "";
  const minimumPlatformRetainedMinor = Number(tipLedger.minimum_platform_retained_minor);
  if (!Number.isSafeInteger(allowancePence) || allowancePence < 0 ||
      !Number.isSafeInteger(platformFeePence) || platformFeePence < 0 ||
      !/^[a-z]{3}$/.test(ledgerCurrency) ||
      !Number.isSafeInteger(minimumPlatformRetainedMinor) || minimumPlatformRetainedMinor < 1) {
    throw new Error("Tester tip ledger contains invalid currency, minimum margin or fee amounts.");
  }
  const split = calculateProcessingAllowanceReconciliationWithMinimum(
    actualTotalCostPence, allowancePence, platformFeePence, minimumPlatformRetainedMinor,
  );
  const applicationFee = await stripeV1Get(`application_fees/${encodeURIComponent(feeId)}`);
  const feeAmount = Number(applicationFee.amount);
  const feeRefunded = Number(applicationFee.amount_refunded ?? 0);
  const chargeAmount = Number(charge.amount);
  const chargeRefunded = Number(charge.amount_refunded ?? 0);
  const expectedApplicationFee = Number(tipLedger.application_fee_amount_pence);
  const expectedChargeAmount = Number(tipLedger.total_amount_pence);
  const applicationFeeCurrency = typeof applicationFee.currency === "string"
    ? applicationFee.currency.toLowerCase() : "";
  if (![feeAmount, feeRefunded, chargeAmount, chargeRefunded,
        expectedApplicationFee, expectedChargeAmount].every(Number.isSafeInteger) ||
      feeAmount !== expectedApplicationFee || chargeAmount !== expectedChargeAmount ||
      chargeCurrency !== ledgerCurrency || applicationFeeCurrency !== ledgerCurrency ||
      feeAmount < 0 || feeRefunded < 0 || feeRefunded > feeAmount ||
      chargeAmount < 0 || chargeRefunded < 0 || chargeRefunded > chargeAmount) {
    throw new Error("Stripe charge or application-fee amounts do not match the saved local-currency tester-tip ledger.");
  }

  const feeRefunds = await listApplicationFeeRefunds(feeId);
  const chargeRefunds = await listChargeRefunds(chargeId, connectedAccountId);
  const activeRefundAmount = (rows: JsonRecord[]) => rows.reduce((total, row) => {
    const status = typeof row.status === "string" ? row.status : "succeeded";
    if (!["pending", "succeeded"].includes(status)) return total;
    const amount = Number(row.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new Error("Stripe returned an invalid active refund amount.");
    }
    const next = total + amount;
    if (!Number.isSafeInteger(next)) throw new Error("Stripe refund totals exceed the supported range.");
    return next;
  }, 0);
  const feeRefundedTotal = Math.max(feeRefunded, activeRefundAmount(feeRefunds));
  const chargeRefundedTotal = Math.max(chargeRefunded, activeRefundAmount(chargeRefunds));
  const findTagged = (rows: JsonRecord[], purpose: string) => {
    const matches = rows.filter(row => {
      const metadata = isRecord(row.metadata) ? row.metadata : {};
      return metadata.tester_tip_id === tipId && metadata.purpose === purpose;
    });
    if (matches.length > 1) throw new Error(`Multiple Stripe refunds exist for tester-tip leg: ${purpose}.`);
    return matches[0];
  };
  const statusOf = (refund: JsonRecord) => {
    const status = typeof refund.status === "string" ? refund.status : "succeeded";
    return status === "pending" ? "pending" : ["failed", "canceled"].includes(status) ? "failed" : "succeeded";
  };
  const recordLeg = async (
    leg: "tester" | "developer" | "application_fee_offset",
    status: "pending" | "succeeded" | "failed" | "manual_review" | "not_required",
    refundId: string | null,
  ) => {
    const { error } = await admin.rpc("tester_tip_set_processing_refund_leg", {
      p_tip_id: tipId, p_leg: leg, p_status: status, p_refund_id: refundId,
      p_shortfall_pence: split.shortfallPence,
    });
    if (error) throw error;
  };

  const { error: actualFeeRecordError } = await admin.rpc("tester_tip_record_actual_stripe_fees", {
    p_tip_id: tipId,
    p_actual_processing_fee_pence: actualProcessingFeePence,
    p_actual_fx_fee_pence: actualFxFeePence,
  });
  if (actualFeeRecordError) throw actualFeeRecordError;
  const { error: retainedFeeAuditError } = await admin.schema("playtested_studios")
    .from("tester_tips")
    .update({
      processing_fee_platform_absorbed_pence: split.platformFeeAbsorbedPence,
      platform_fee_retained_pence: split.platformFeeRetainedPence,
      actual_processing_fee_settlement_minor: feeComponents.processingFeeSettlementMinor,
      actual_fx_fee_settlement_minor: feeComponents.fxFeeSettlementMinor,
      fee_settlement_currency: settlementCurrency,
      fee_exchange_rate: typeof balance.exchange_rate === "number" ? balance.exchange_rate : null,
    })
    .eq("id", tipId);
  if (retainedFeeAuditError) throw retainedFeeAuditError;

  // Cross-currency reimbursement and any FX or unclassified fee component
  // remain manual until their refund conversion semantics are verified. Also
  // stop if the allowance overrun would leave less than £1 retained by Playtested.
  if (!expectedSettlementCurrency || expectedSettlementCurrency !== settlementCurrency ||
      feeComponents.hasUnknownFeeTypes || !feeComponents.itemizationMatchesBalanceFee ||
      chargeCurrency !== settlementCurrency || feeComponents.fxFeeSettlementMinor > 0 ||
      fxFeeTransactions.length > 0 || !split.canReconcileAutomatically) {
    await recordLeg("tester", "manual_review", null);
    await recordLeg("developer", "manual_review", null);
    await recordLeg("application_fee_offset", "manual_review", null);
    return;
  }

  // Leg 1: reimburse the tester from the platform application fee.
  if (split.testerReimbursementPence === 0) {
    await recordLeg("tester", "not_required", null);
  } else {
    let refund = findTagged(feeRefunds, "tester_tip_processing_fee_offset");
    if (refund && Number(refund.amount) !== split.testerReimbursementPence) {
      await recordLeg("tester", "manual_review", typeof refund.id === "string" ? refund.id : null);
      return;
    }
    if (!refund) {
      const amount = availableApplicationFeeRefund(split.testerReimbursementPence, feeAmount, feeRefundedTotal);
      if (amount !== split.testerReimbursementPence) {
        await recordLeg("tester", "manual_review", null);
        return;
      }
      await recordLeg("tester", "pending", null);
      refund = await stripePostForm(`application_fees/${encodeURIComponent(feeId)}/refunds`, {
        amount: String(amount),
        "metadata[tester_tip_id]": tipId,
        "metadata[purpose]": "tester_tip_processing_fee_offset",
      }, `playtested-tip-${tipId}-tester-fee-refund`);
    }
    if (typeof refund.id !== "string") throw new Error("Stripe did not return the tester reimbursement refund ID.");
    await recordLeg("tester", statusOf(refund), refund.id);
    if (statusOf(refund) !== "succeeded") return;
  }

  // Legs 2 and 3 are a matched pair. Do not return an allowance unless both
  // Stripe ledgers have capacity for the same amount.
  if (split.unusedAllowancePence === 0) {
    await recordLeg("developer", "not_required", null);
    await recordLeg("application_fee_offset", "not_required", null);
    await reconcileTesterTipPlatformFeeSettlement(tipId, feeId, admin);
    return;
  }
  // Refresh after the tester reimbursement: its application-fee refund
  // consumes capacity needed by the matching developer-return offset.
  const feeRefundsAfterTester = await listApplicationFeeRefunds(feeId);
  const feeRefundedAfterTester = Math.max(
    feeRefunded, activeRefundAmount(feeRefundsAfterTester),
  );
  const feeCapacity = Math.max(0, feeAmount - feeRefundedAfterTester);
  const chargeCapacity = Math.max(0, chargeAmount - chargeRefundedTotal);
  if (feeCapacity < split.unusedAllowancePence || chargeCapacity < split.unusedAllowancePence) {
    await recordLeg("developer", "manual_review", null);
    await recordLeg("application_fee_offset", "manual_review", null);
    return;
  }

  let developerRefund = findTagged(chargeRefunds, "tester_tip_unused_allowance_return");
  if (developerRefund && Number(developerRefund.amount) !== split.unusedAllowancePence) {
    await recordLeg("developer", "manual_review", typeof developerRefund.id === "string" ? developerRefund.id : null);
    return;
  }
  if (!developerRefund) {
    await recordLeg("developer", "pending", null);
    developerRefund = await stripePostForm(`charges/${encodeURIComponent(chargeId)}/refunds`, {
      amount: String(split.unusedAllowancePence),
      "metadata[tester_tip_id]": tipId,
      "metadata[purpose]": "tester_tip_unused_allowance_return",
    }, `playtested-tip-${tipId}-developer-allowance-refund`, connectedAccountId);
  }
  if (typeof developerRefund.id !== "string") throw new Error("Stripe did not return the developer allowance refund ID.");
  await recordLeg("developer", statusOf(developerRefund), developerRefund.id);
  if (statusOf(developerRefund) !== "succeeded") return;

  let offsetRefund = findTagged(feeRefundsAfterTester, "tester_tip_unused_allowance_offset");
  if (offsetRefund && Number(offsetRefund.amount) !== split.unusedAllowancePence) {
    await recordLeg("application_fee_offset", "manual_review", typeof offsetRefund.id === "string" ? offsetRefund.id : null);
    return;
  }
  if (!offsetRefund) {
    await recordLeg("application_fee_offset", "pending", null);
    offsetRefund = await stripePostForm(`application_fees/${encodeURIComponent(feeId)}/refunds`, {
      amount: String(split.unusedAllowancePence),
      "metadata[tester_tip_id]": tipId,
      "metadata[purpose]": "tester_tip_unused_allowance_offset",
    }, `playtested-tip-${tipId}-allowance-fee-offset`);
  }
  if (typeof offsetRefund.id !== "string") throw new Error("Stripe did not return the application-fee offset refund ID.");
  await recordLeg("application_fee_offset", statusOf(offsetRefund), offsetRefund.id);
  await reconcileTesterTipPlatformFeeSettlement(tipId, feeId, admin);
}

export async function POST(request: Request) {
  const rawBody = await request.text();
  if (rawBody.length > 1024 * 1024) return NextResponse.json({ error: "Payload too large." }, { status: 413 });

  // Parse only to select the expected endpoint secret. No event data is acted on
  // until its signature has been verified with that event family's own secret.
  let event: JsonRecord;
  try {
    const parsed: unknown = JSON.parse(rawBody);
    if (!isRecord(parsed) || typeof parsed.type !== "string") throw new Error("Invalid event");
    event = parsed;
  } catch {
    return NextResponse.json({ error: "Invalid event payload." }, { status: 400 });
  }

  const eventDataForRouting = isRecord(event.data) ? event.data : {};
  const eventObjectForRouting = isRecord(eventDataForRouting.object) ? eventDataForRouting.object : {};
  const eventMetadataForRouting = isRecord(eventObjectForRouting.metadata) ? eventObjectForRouting.metadata : {};
  const eventObjectIdForRouting = typeof eventObjectForRouting.id === "string" ? eventObjectForRouting.id : "";
  const isPlatformUnlockEvent = typeof eventMetadataForRouting.developer_reciprocity_unlock_id === "string";
  const requestedUnlockMode = typeof eventMetadataForRouting.developer_reciprocity_payment_mode === "string"
    ? eventMetadataForRouting.developer_reciprocity_payment_mode : "";
  const isTestModePlatformUnlock = isPlatformUnlockEvent && (
    requestedUnlockMode === "test" ||
    (!requestedUnlockMode && eventObjectIdForRouting.startsWith("cs_test_"))
  );
  if (
    isPlatformUnlockEvent &&
    eventObjectIdForRouting.startsWith("cs_") &&
    requestedUnlockMode &&
    ((requestedUnlockMode === "test") !== eventObjectIdForRouting.startsWith("cs_test_"))
  ) {
    return NextResponse.json({ error: "Campaign unlock payment mode does not match the Stripe Checkout Session." }, { status: 400 });
  }
  // The admin sandbox is verified with its dedicated test-mode signing secret.
  // Normal platform payments continue to use the production platform secret.
  const webhookSecret = isTestModePlatformUnlock
    ? process.env.STRIPE_RECIPROCITY_TEST_WEBHOOK_SECRET
    : isPlatformUnlockEvent ||
        event.type === "application_fee.created" || event.type === "application_fee.refunded" ||
        event.type === "application_fee.refund.updated"
      ? process.env.STRIPE_WEBHOOK_SECRET
      : process.env.STRIPE_CONNECT_WEBHOOK_SECRET;
  if (!webhookSecret) {
    return NextResponse.json({ error: "Webhook is not configured." }, { status: 503 });
  }
  const signature = request.headers.get("stripe-signature");
  if (!verifyStripeWebhook(rawBody, signature, webhookSecret)) {
    return NextResponse.json({ error: "Invalid Stripe signature." }, { status: 400 });
  }

  try {
    const admin = createAdminClient();
    const data = isRecord(event.data) ? event.data : {};
    const object = isRecord(data.object) ? data.object : {};
    const metadata = isRecord(object.metadata) ? object.metadata : {};
    const metadataTipId = typeof metadata.tester_tip_id === "string" ? metadata.tester_tip_id : null;
    const metadataUnlockId = typeof metadata.developer_reciprocity_unlock_id === "string"
      ? metadata.developer_reciprocity_unlock_id : null;
    const objectId = typeof object.id === "string" ? object.id : null;
    const paymentIntentId = typeof object.payment_intent === "string"
      ? object.payment_intent
      : object.object === "payment_intent" ? objectId : null;
    const connectedAccountId = typeof event.account === "string" ? event.account : undefined;

    // Sandbox unlock events are signature-verified with the test webhook secret,
    // then acknowledged without writing to production payment or credit ledgers.
    if (isTestModePlatformUnlock && metadataUnlockId) {
      if (event.type === "checkout.session.completed") {
        const amountMinor = typeof object.amount_total === "number" ? object.amount_total : Number.NaN;
        const currency = typeof object.currency === "string" ? object.currency.toLowerCase() : "";
        const metadataAmount = Number(metadata.amount_minor);
        const metadataCurrency = typeof metadata.currency === "string" ? metadata.currency.toLowerCase() : "";
        if (
          object.payment_status !== "paid" ||
          !Number.isSafeInteger(amountMinor) ||
          amountMinor <= 0 ||
          !["gbp", "eur", "usd", "cad"].includes(currency) ||
          metadataAmount !== amountMinor ||
          metadataCurrency !== currency
        ) {
          throw new Error("Sandbox campaign unlock Checkout completed without the exact quoted total.");
        }
      }
      return NextResponse.json({ received: true, sandbox: true });
    }

    if (event.type === "application_fee.created" || event.type === "application_fee.refunded") {
      // application_fee.refunded carries the parent ApplicationFee, not the
      // individual FeeRefund. Re-fetch current Stripe state and resume all
      // idempotent reconciliation legs from the authoritative fee/charge.
      await reconcileTesterTipApplicationFee(object, admin);
    } else if (event.type === "application_fee.refund.updated") {
      const refundId = typeof object.id === "string" ? object.id : null;
      const feeId = stripeId(object.fee ?? object.application_fee);
      const tipId = typeof metadata.tester_tip_id === "string" ? metadata.tester_tip_id : null;
      const amount = Number(object.amount);
      const currency = typeof object.currency === "string" ? object.currency.toLowerCase() : "";
      const refundStatus = typeof object.status === "string" ? object.status : "succeeded";
      if (refundId && feeId && tipId && Number.isSafeInteger(amount) && amount > 0 &&
          currency && ["pending","succeeded","failed","canceled"].includes(refundStatus)) {
        const { error } = await admin.rpc("tester_tip_record_refund_event", {
          p_tip_id: tipId, p_refund_kind: "platform_application_fee",
          p_stripe_refund_id: refundId, p_stripe_parent_id: feeId,
          p_amount_pence: amount, p_currency: currency,
          p_refund_status: refundStatus, p_purpose: typeof metadata.purpose === "string" ? metadata.purpose : null,
        });
        if (error) throw error;

        const purpose = typeof metadata.purpose === "string" ? metadata.purpose : "";
        const leg = purpose === "tester_tip_processing_fee_offset" ? "tester"
          : purpose === "tester_tip_unused_allowance_offset" ? "application_fee_offset" : null;
        const legStatus = refundStatus === "pending" ? "pending"
          : refundStatus === "succeeded" ? "succeeded"
          : ["failed","canceled"].includes(refundStatus) ? "failed" : null;
        if (leg && legStatus) {
          const { error: legError } = await admin.rpc("tester_tip_set_processing_refund_leg", {
            p_tip_id: tipId, p_leg: leg, p_status: legStatus, p_refund_id: refundId,
          });
          if (legError) throw legError;
          if (legStatus === "succeeded" && feeId) {
            const fee = await stripeV1Get(`application_fees/${encodeURIComponent(feeId)}`);
            const feeChargeId = stripeId(fee.charge);
            const feeAccountId = stripeId(fee.account) ?? connectedAccountId;
            if (!feeChargeId || !feeAccountId) {
              throw new Error("The application fee is missing its charge or connected-account reference.");
            }
            await reconcileTesterTipApplicationFee(
              { id: feeId, charge: feeChargeId, account: feeAccountId }, admin,
            );
          }
        }
      }
    } else if (event.type === "refund.updated") {
      const refundId = typeof object.id === "string" ? object.id : null;
      const chargeId = stripeId(object.charge);
      const tipId = typeof metadata.tester_tip_id === "string" ? metadata.tester_tip_id : null;
      const purpose = typeof metadata.purpose === "string" ? metadata.purpose : "";
      const refundStatus = typeof object.status === "string" ? object.status : "succeeded";
      const amount = Number(object.amount);
      const currency = typeof object.currency === "string" ? object.currency.toLowerCase() : "";
      const connectedAccount = typeof event.account === "string" ? event.account : null;
      if (refundId && chargeId && tipId && connectedAccount &&
          purpose === "tester_tip_unused_allowance_return" &&
          Number.isSafeInteger(amount) && amount > 0 && currency &&
          ["pending","succeeded","failed","canceled"].includes(refundStatus)) {
        const { error: refundError } = await admin.rpc("tester_tip_record_refund_event", {
          p_tip_id: tipId, p_refund_kind: "customer_charge",
          p_stripe_refund_id: refundId, p_stripe_parent_id: chargeId,
          p_amount_pence: amount, p_currency: currency,
          p_refund_status: refundStatus, p_purpose: purpose,
        });
        if (refundError) throw refundError;
        const legStatus = refundStatus === "pending" ? "pending"
          : refundStatus === "succeeded" ? "succeeded" : "failed";
        const { error: legError } = await admin.rpc("tester_tip_set_processing_refund_leg", {
          p_tip_id: tipId, p_leg: "developer", p_status: legStatus, p_refund_id: refundId,
        });
        if (legError) throw legError;
        if (legStatus === "succeeded") {
          const charge = await stripeV1Get(`charges/${encodeURIComponent(chargeId)}`, connectedAccount);
          const feeId = stripeId(charge.application_fee);
          if (!feeId) throw new Error("The connected-account charge is missing its application fee.");
          await reconcileTesterTipApplicationFee(
            { id: feeId, charge: chargeId, account: connectedAccount }, admin,
          );
        }
      }
    }


    if (event.type === "checkout.session.completed" && metadataUnlockId && objectId) {
      const amountMinor = typeof object.amount_total === "number" ? object.amount_total : Number.NaN;
      const currency = typeof object.currency === "string" ? object.currency.toLowerCase() : "";
      const metadataAmount = Number(metadata.amount_minor);
      const metadataCurrency = typeof metadata.currency === "string" ? metadata.currency.toLowerCase() : "";
      if (
        object.payment_status !== "paid" ||
        !Number.isSafeInteger(amountMinor) ||
        amountMinor <= 0 ||
        !["gbp", "eur", "usd", "cad"].includes(currency) ||
        metadataAmount !== amountMinor ||
        metadataCurrency !== currency
      ) {
        throw new Error("Campaign unlock Checkout completed without the exact stored local-currency total.");
      }
      const { error } = await admin.rpc("complete_developer_reciprocity_unlock_payment", {
        p_unlock_id: metadataUnlockId,
        p_session_id: objectId,
        p_payment_intent_id: paymentIntentId,
        p_amount_pence: amountMinor,
        p_currency: currency,
      });
      if (error) throw error;
    } else if (event.type === "checkout.session.expired" && metadataUnlockId && objectId) {
      const { error } = await admin.rpc("expire_developer_reciprocity_unlock_payment", {
        p_unlock_id: metadataUnlockId, p_session_id: objectId, p_status: "expired",
      });
      if (error) throw error;
    } else if (event.type === "checkout.session.async_payment_failed" && metadataUnlockId && objectId) {
      const { error } = await admin.rpc("expire_developer_reciprocity_unlock_payment", {
        p_unlock_id: metadataUnlockId, p_session_id: objectId, p_status: "failed",
      });
      if (error) throw error;
    } else if (event.type === "checkout.session.completed" && object.payment_status === "paid" && metadataTipId && objectId) {
      const { error } = await admin.rpc("tester_tip_mark_paid", {
        p_tip_id: metadataTipId, p_session_id: objectId, p_payment_intent_id: paymentIntentId,
      });
      if (error) throw error;
    } else if (event.type === "checkout.session.expired" && metadataTipId) {
      if (!objectId || !connectedAccountId) throw new Error("Expired Checkout event is missing its Session or connected account.");
      const { error } = await admin.rpc("tester_tip_mark_expired", {
        p_tip_id: metadataTipId, p_session_id: objectId, p_connected_account_id: connectedAccountId,
      });
      if (error) throw error;
    } else if (event.type === "payment_intent.payment_failed" && metadataTipId) {
      const { error } = await admin.rpc("tester_tip_mark_failed", { p_tip_id: metadataTipId });
      if (error) throw error;
    } else if ((event.type === "charge.refunded" || event.type === "charge.dispute.created" ||
      event.type === "charge.dispute.updated" || event.type === "charge.dispute.closed" ||
      event.type === "charge.dispute.funds_reinstated" || event.type === "charge.dispute.funds_withdrawn") &&
      paymentIntentId && objectId) {
      // Stripe does not guarantee event delivery order. Resolve the tip from PaymentIntent
      // metadata so refunds/disputes can be recorded even before checkout.session.completed.
      let tipId = metadataTipId;
      if (!tipId) {
        const paymentIntent = await stripeV1Get(
          `payment_intents/${encodeURIComponent(paymentIntentId)}`, connectedAccountId,
        );
        const paymentMetadata = isRecord(paymentIntent.metadata) ? paymentIntent.metadata : {};
        tipId = typeof paymentMetadata.tester_tip_id === "string" ? paymentMetadata.tester_tip_id : null;
      }
      if (tipId && event.type === "charge.refunded") {
        const customerRefundedPence = Number(object.amount_refunded ?? 0);
        if (!Number.isSafeInteger(customerRefundedPence) || customerRefundedPence <= 0) {
          return NextResponse.json({ received: true });
        }
        const { error } = await admin.rpc("tester_tip_mark_refund", {
          p_tip_id: tipId, p_payment_intent_id: paymentIntentId, p_charge_id: objectId,
          p_refunded_amount_pence: customerRefundedPence,
          p_charge_amount_pence: Number(object.amount ?? 0),
        });
        if (error) throw error;

        // Record individual Stripe refunds as well as the cumulative charge total.
        // This preserves partial-refund history and keeps charge refunds distinct
        // from application-fee refunds.
        // Retrieve the complete refund list rather than relying on the charge
        // event's embedded first page, which may omit older partial refunds.
        const refundRows = await listChargeRefunds(objectId, connectedAccountId);
        for (const refund of refundRows) {
          const refundId = typeof refund.id === "string" ? refund.id : null;
          const amount = Number(refund.amount);
          const currency = typeof refund.currency === "string" ? refund.currency.toLowerCase() : "";
          const refundStatus = typeof refund.status === "string" ? refund.status : null;
          if (!refundId || !Number.isSafeInteger(amount) || amount <= 0 || !currency ||
              !refundStatus || !["pending","succeeded","failed","canceled"].includes(refundStatus)) continue;
          const { error: refundError } = await admin.rpc("tester_tip_record_refund_event", {
            p_tip_id: tipId, p_refund_kind: "customer_charge",
            p_stripe_refund_id: refundId, p_stripe_parent_id: objectId,
            p_amount_pence: amount, p_currency: currency,
            p_refund_status: refundStatus, p_purpose: typeof refund.reason === "string" ? refund.reason : null,
          });
          if (refundError) throw refundError;
        }
      } else if (tipId && (event.type === "charge.dispute.created" ||
        event.type === "charge.dispute.updated" || event.type === "charge.dispute.closed" ||
        event.type === "charge.dispute.funds_reinstated" || event.type === "charge.dispute.funds_withdrawn")) {
        // Dispute event IDs are dp_...; the charge reference remains ch_....
        const disputeChargeId = stripeId(object.charge);
        const disputeId = typeof object.id === "string" ? object.id : null;
        const disputeStatus = typeof object.status === "string" ? object.status : null;
        if (!disputeChargeId || !disputeId || !disputeStatus) {
          throw new Error("Dispute event is missing its charge, dispute ID or status.");
        }
        const isClosed = event.type === "charge.dispute.closed" ||
          disputeStatus === "won" || disputeStatus === "lost" || disputeStatus === "warning_closed";
        const eventCreated = Number(event.created);
        const closedAt = isClosed
          ? Number.isSafeInteger(eventCreated) && eventCreated > 0
            ? new Date(eventCreated * 1000).toISOString()
            : new Date().toISOString()
          : null;
        // Stripe's countered-fee criteria require the chronological position
        // of this dispute among every dispute on the same charge.
        const disputeRows = await listChargeDisputes(disputeChargeId, connectedAccountId);
        const orderedDisputes = [...disputeRows].sort((a, b) => {
          const aCreated = Number(a.created);
          const bCreated = Number(b.created);
          return aCreated - bCreated || String(a.id ?? "").localeCompare(String(b.id ?? ""));
        });
        const disputeIndex = orderedDisputes.findIndex(row => row.id === disputeId);
        if (disputeIndex < 0) {
          throw new Error("The current dispute was not returned in Stripe's charge dispute history.");
        }
        const currentDispute = orderedDisputes[disputeIndex];
        const evidenceDetails = isRecord(currentDispute.evidence_details) ? currentDispute.evidence_details : {};
        const paymentMethodDetails = isRecord(currentDispute.payment_method_details)
          ? currentDispute.payment_method_details : {};
        const submissionCount = Number(evidenceDetails.submission_count ?? 0);
        const submissionMethod = typeof evidenceDetails.submission_method === "string"
          ? evidenceDetails.submission_method : null;
        const hasEvidence = evidenceDetails.has_evidence === true;
        const paymentMethodType = typeof paymentMethodDetails.type === "string"
          ? paymentMethodDetails.type : null;
        const assessment = assessStripeCounteredDisputeFee({
          status: disputeStatus,
          paymentMethodType,
          submissionCount,
          submissionMethod,
          hasEvidence,
          disputeIndexOnCharge: disputeIndex,
        });
        if (event.type === "charge.dispute.closed") {
          // Countered-fee eligibility is a final assessment. Do not let created,
          // updated, or funds-reinstated events overwrite the evidence snapshot.
          const { error } = await admin.rpc("tester_tip_record_dispute_assessment", {
            p_tip_id: tipId,
            p_payment_intent_id: paymentIntentId,
            p_charge_id: disputeChargeId,
            p_dispute_id: disputeId,
            p_dispute_status: disputeStatus,
            p_dispute_fee_pence: null,
            p_dispute_fee_currency: null,
            p_dispute_closed_at: closedAt,
            p_event_created_at: Number.isSafeInteger(eventCreated) && eventCreated > 0
              ? new Date(eventCreated * 1000).toISOString()
              : null,
            p_countered_fee_eligible: assessment.eligible,
            p_countered_fee_reason: assessment.reason,
            p_dispute_index_on_charge: disputeIndex,
            p_payment_method_type: paymentMethodType,
            p_evidence_submission_count: Number.isSafeInteger(submissionCount) && submissionCount >= 0
              ? submissionCount : null,
            p_evidence_submission_method: submissionMethod,
            p_has_evidence: hasEvidence,
          });
          if (error) throw error;
        } else {
          // Preserve lifecycle updates without mutating the closed-event assessment.
          const { error } = await admin.rpc("tester_tip_record_dispute", {
            p_tip_id: tipId,
            p_payment_intent_id: paymentIntentId,
            p_charge_id: disputeChargeId,
            p_dispute_id: disputeId,
            p_dispute_status: disputeStatus,
            p_dispute_fee_pence: null,
            p_dispute_fee_currency: null,
            p_dispute_closed_at: closedAt,
            p_event_created_at: Number.isSafeInteger(eventCreated) && eventCreated > 0
              ? new Date(eventCreated * 1000).toISOString()
              : null,
          });
          if (error) throw error;
        }
      }
    }

    return NextResponse.json({ received: true });
  } catch {
    // A non-2xx response makes Stripe retry delivery; never acknowledge a failed ledger write.
    return NextResponse.json({ error: "Webhook processing failed." }, { status: 500 });
  }
}
