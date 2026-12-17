export type StripeExternalBankAccount = {
  object?: unknown;
  currency?: unknown;
};

export type StripeExternalAccountsResponse = {
  data?: unknown;
  has_more?: unknown;
};

export type TesterTipSettlementCurrency = {
  settlementCurrency: string;
  currencyConversionRequired: boolean;
};

const SUPPORTED_SETTLEMENT_CURRENCIES = new Set([
  "gbp", "eur", "usd", "cad", "czk", "dkk", "huf", "chf",
  "nok", "pln", "ron", "sek",
]);

/**
 * Resolve the currency Stripe will settle a direct charge into for a connected
 * Merchant account. With no bank account in the charge currency, funds settle
 * in the account's primary currency. An additional bank account in the charge
 * currency enables multi-currency settlement, which has a separate pricing
 * model and must not be confused with ordinary FX conversion.
 *
 * We fail closed for multi-currency settlement until its exact fee schedule
 * has been verified and configured separately.
 */
export function resolveTesterTipSettlementCurrency(input: {
  defaultCurrency: unknown;
  chargeCurrency: string;
  externalAccounts: StripeExternalAccountsResponse;
}): TesterTipSettlementCurrency {
  const chargeCurrency = input.chargeCurrency.trim().toLowerCase();
  const defaultCurrency = typeof input.defaultCurrency === "string"
    ? input.defaultCurrency.trim().toLowerCase()
    : "";

  if (!/^[a-z]{3}$/.test(chargeCurrency) || !/^[a-z]{3}$/.test(defaultCurrency) ||
      !SUPPORTED_SETTLEMENT_CURRENCIES.has(chargeCurrency) ||
      !SUPPORTED_SETTLEMENT_CURRENCIES.has(defaultCurrency)) {
    throw new Error("Stripe did not return a supported account settlement currency. No payment has been started.");
  }

  if (input.externalAccounts.has_more === true) {
    throw new Error("Stripe returned more settlement bank accounts than could be checked. No payment has been started.");
  }
  if (!Array.isArray(input.externalAccounts.data)) {
    throw new Error("Stripe settlement bank accounts could not be verified. No payment has been started.");
  }

  const bankAccountCurrencies = new Set<string>();
  for (const entry of input.externalAccounts.data) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new Error("Stripe returned an invalid settlement bank-account record. No payment has been started.");
    }
    const account = entry as StripeExternalBankAccount;
    if (account.object !== "bank_account") continue;
    if (typeof account.currency !== "string" || !/^[a-z]{3}$/i.test(account.currency)) {
      throw new Error("Stripe returned a bank account without a valid settlement currency. No payment has been started.");
    }
    bankAccountCurrencies.add(account.currency.toLowerCase());
  }

  if (chargeCurrency !== defaultCurrency && bankAccountCurrencies.has(chargeCurrency)) {
    throw new Error(
      "This tester's Stripe account has an additional " + chargeCurrency.toUpperCase() +
      " settlement bank account. Multi-currency settlement fees are not yet priced for Playtested, so no payment has been started.",
    );
  }

  return {
    settlementCurrency: defaultCurrency,
    currencyConversionRequired: chargeCurrency !== defaultCurrency,
  };
}

/**
 * Read Stripe's live account default currency and its bank-account currencies
 * before making a quote. The callback must use the correct live or test-mode
 * Stripe key for its environment.
 */
export async function loadTesterTipSettlementCurrency(
  accountId: string,
  getV1: (path: string) => Promise<Record<string, unknown>>,
  chargeCurrency = "gbp",
): Promise<TesterTipSettlementCurrency> {
  if (!/^acct_[A-Za-z0-9]+$/.test(accountId)) {
    throw new Error("The tester Stripe account could not be verified. No payment has been started.");
  }
  const encodedAccountId = encodeURIComponent(accountId);
  const [account, externalAccounts] = await Promise.all([
    getV1("accounts/" + encodedAccountId),
    getV1("accounts/" + encodedAccountId + "/external_accounts?object=bank_account&limit=100"),
  ]);
  return resolveTesterTipSettlementCurrency({
    defaultCurrency: account.default_currency,
    chargeCurrency,
    externalAccounts: externalAccounts as StripeExternalAccountsResponse,
  });
}

/**
 * Read the actual settlement currency used when a pending checkout was first
 * quoted. Old or malformed snapshots fail closed instead of reusing an amount
 * that may no longer cover the account's currency-conversion costs.
 */
export function readTesterTipSettlementCurrencySnapshot(snapshot: unknown): string {
  if (!Array.isArray(snapshot)) {
    throw new Error("The saved tester-tip quote has no settlement-currency evidence. Recalculate before checkout.");
  }
  const entry = snapshot.find((candidate) =>
    typeof candidate === "object" && candidate !== null && !Array.isArray(candidate) &&
    "settlement_currency" in candidate,
  );
  if (!entry || typeof (entry as {settlement_currency?:unknown}).settlement_currency !== "string") {
    throw new Error("The saved tester-tip quote has no settlement-currency evidence. Recalculate before checkout.");
  }
  const currency = (entry as {settlement_currency:string}).settlement_currency.trim().toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) {
    throw new Error("The saved tester-tip quote contains an invalid settlement currency. Recalculate before checkout.");
  }
  return currency;
}


/**
 * Read the charge currency saved with a pending checkout. This must match
 * both the ledger currency and the tester's currently verified payout currency.
 */
export function readTesterTipChargeCurrencySnapshot(snapshot: unknown): string {
  if (!Array.isArray(snapshot)) {
    throw new Error("The saved tester-tip quote has no charge-currency evidence. Recalculate before checkout.");
  }
  const entry = snapshot.find((candidate) =>
    typeof candidate === "object" && candidate !== null && !Array.isArray(candidate) &&
    "charge_currency" in candidate,
  );
  if (!entry || typeof (entry as {charge_currency?:unknown}).charge_currency !== "string") {
    throw new Error("The saved tester-tip quote has no charge-currency evidence. Recalculate before checkout.");
  }
  const currency = (entry as {charge_currency:string}).charge_currency.trim().toLowerCase();
  if (!/^[a-z]{3}$/.test(currency)) {
    throw new Error("The saved tester-tip quote contains an invalid charge currency. Recalculate before checkout.");
  }
  return currency;
}
