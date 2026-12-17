import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const component = await readFile(new URL("../app/components/FeedbackUsefulness.tsx", import.meta.url), "utf8");
const checkout = await readFile(new URL("../app/api/tester-tips/checkout/route.ts", import.meta.url), "utf8");
const quote = await readFile(new URL("../app/api/tester-tips/quote/route.ts", import.meta.url), "utf8");
const previewPricing = await readFile(new URL("../lib/tester-tips/pricing.ts", import.meta.url), "utf8");
const previewAllowance = await readFile(new URL("../lib/tester-tips/processing-allowance.ts", import.meta.url), "utf8");
const developerCurrencyHelpers = await readFile(new URL("../lib/tester-tips/developer-currency.ts", import.meta.url), "utf8");

assert.ok(quote.includes('if (!currencyOnly && (amount === null || !/^\\d+$/.test(amount)))'),
  "the quote endpoint must accept numeric tip amounts and allow the authenticated currency-only discovery request");
assert.match(quote, /getTesterTipDeveloperCurrencyForCardOrigin\(cardCountry as TesterTipCardCountryEstimate\)/,
  "the developer-facing amount currency must follow the selected card-issuing region");
assert.match(developerCurrencyHelpers, /presetTipAmountsMinor: \[500, 1000, 1500\]/,
  "developer-facing presets must be based on the GBP reference amounts and converted to the developer display currency");
assert.match(quote, /getDeveloperTipAmountBounds\(developerRate\)/,
  "the quote endpoint must apply the developer-currency amount limits");
assert.match(quote, /convertDeveloperTipToPayoutCurrency\(tipAmountPence, developerRate, payoutRate\)/,
  "the developer-entered amount must be converted server-side into the tester payout currency before fee calculation");
assert.match(quote, /tipAmountMinor: payoutTipAmountMinor/,
  "pricing and settlement must use the tester's local payout-currency amount");
assert.match(quote, /developerTotalEquivalentPence/,
  "the quote must provide an indicative total in the developer display currency");
assert.ok(component.includes('currencyOnly: "1"') && component.includes("cardCountry: cardCountryEstimate"),
  "the tip form must obtain payout currency from the authenticated server endpoint");
assert.ok(component.includes("tipPresetAmountsPence.map") && component.includes("tipCurrency.toUpperCase()"),
  "quick-tip buttons must use the converted local-currency presets");
assert.ok(component.includes('formatMoney(tipQuote.tipAmountPence, tipQuote.currency ?? tipCurrency)'),
  "the full quote must format the tester's amount in the currency confirmed by the server");
assert.match(component, /Estimated Stripe card processing fee/,
  "the developer quote must show the actual estimated Stripe card fee separately");
assert.doesNotMatch(component, /Processing and FX allowance added to total/,
  "the duplicate processing and FX allowance row must not appear in the quote breakdown");
assert.match(component, /Estimated Stripe card processing fee/,
  "the estimated card processing fee must remain visible after removing the duplicate allowance row");
assert.match(component, /Total charged by Stripe/,
  "the final tester-local charge total must remain visible and include the processing allowance");
assert.match(component, /Region where your payment card was issued/,
  "the developer must identify the card country used for the fee estimate");
assert.match(component, /Amounts are shown in \{tipCurrency\.toUpperCase\(\)\} for the developer/);
assert.match(component, /Stripe Checkout charges in \{tipPayoutCurrency\.toUpperCase\(\)\}/);
assert.match(component, /Approximate total in \{tipQuote\.developerCurrency\.toUpperCase\(\)\} \(ECB\)/);
const cardRegionOptions = [
  '<option value="GB">United Kingdom</option>',
  '<option value="FR">EEA / Europe</option>',
  '<option value="US">United States</option>',
  '<option value="CA">Canada</option>',
];
assert.ok(cardRegionOptions.every(option => component.includes(option)),
  "the card-origin selector must offer only UK, EEA, USA and Canada");
assert.ok(cardRegionOptions.every((option, index) => index === 0 ||
  component.indexOf(cardRegionOptions[index - 1]) < component.indexOf(option)),
  "the card-origin regions must appear in a stable UK, EEA, USA, Canada order");
assert.doesNotMatch(component, /<option value="OTHER">/,
  "unsupported other-country estimates must not appear in the checkout selector");
assert.match(component, /cardCountryEstimate/,
  "the selected card country must be sent to the quote and checkout endpoints");
assert.match(quote, /cardCountry/,
  "the quote endpoint must use the payment card issuing country rather than developer country");
assert.match(component, /Total charged by Stripe/,
  "the quote must show the full tester-local Stripe charge total");
assert.match(component, /Tester receives/,
  "the quote must make clear that the tester receives the full tip");
assert.doesNotMatch(component, /The Playtested fee is calculated in the tester/,
  "the live tip dialog must not disclose Playtested's internal margin or processing-cost explanation");
assert.doesNotMatch(component, /This estimate uses the tester payout country[\s\S]*?retained margin/,
  "the live quote must not show a further internal processing-cost explanation");
assert.doesNotMatch(checkout, /line_items\[2\]|Estimated Stripe processing and FX/,
  "Stripe Checkout must not show a separate processing and FX allowance line item");
assert.match(checkout, /"line_items\[1\]\[price_data\]\[unit_amount\]": String\(tip\.application_fee_amount_pence\)/,
  "the single Playtested fee line must include the processing allowance while preserving the same total");
assert.match(checkout, /"payment_intent_data\[application_fee_amount\]": String\(tip\.application_fee_amount_pence\)/,
  "the application fee must include the platform fee and processing allowance");
assert.match(quote, /accounts\/\$\{encodeURIComponent\(accountId\)\}/,
  "quote must retrieve the connected account's actual Stripe settlement currency");
assert.match(quote, /selfTestQuoteOnly = test\.tester_id === user\.id/,
  "a developer who is also the tester may enter quote-only self-test mode");
assert.match(quote, /selfTestQuoteRequested = params\.get\("selfTest"\) === "1"/,
  "the amount quote must explicitly request self-test mode after the authenticated currency check");
assert.match(quote, /selfTestQuoteOnly,/,
  "the server must explicitly identify self-test quotes to the UI");
assert.equal((quote.match(/testerTipNotificationsEnabled\(\) && !currencyOnly && !selfTestQuoteOnly/g) || []).length, 3,
  "self-test quote checks must not send payout setup notifications to the same user");
assert.match(component, /tipSelfTestQuoteOnly/,
  "the UI must track when the server has authorised a self-test quote");
assert.match(component, /Test calculation only\. You cannot send a payment to yourself\./,
  "self-test mode must clearly state that it is quote-only");
assert.match(component, /!adminRegionPreviewMode && \(/,
  "the live checkout button must be hidden in both admin preview entry points");
assert.match(component, /Private multi-region fee preview/,
  "the former private sandbox button must open the regional fee preview");
assert.match(component, /Simulated tester payout location/,
  "the private preview must expose the independent simulated tester payout selector");
assert.match(component, /adminRegionPreviewMode \? "Simulated developer payment card issued in"/,
  "the private preview must expose the independent developer card-origin selector");
assert.match(component, /if \(privateSandboxMode \|\| tipSelfTestQuoteOnly\)/,
  "the checkout handler must hard-block payments from admin preview mode");
assert.doesNotMatch(component, /playtested-preview\.onrender\.com\/api\/tester-tips\/sandbox\/checkout/,
  "regional quote calculation must not call the expiring remote sandbox checkout endpoint");
assert.match(component, /data\.pricingPreviewOnly !== true/,
  "the private preview must reject any quote response that is not explicitly preview-only");
assert.match(checkout, /if \(test\.tester_id === user\.id\) return reply\(403/,
  "the actual payment endpoint must continue to hard-block self-tipping");
assert.match(quote, /settlementCurrency !== chargeCurrency/,
  "quote must require the connected account settlement currency to match the tester's local charge currency");
assert.match(checkout, /settlementCurrency !== chargeCurrency/,
  "checkout must independently enforce matching local charge and settlement currencies before creating a charge");
assert.match(checkout, /TESTER_SETTLEMENT_CURRENCY_MISMATCH/,
  "a charge and payout currency mismatch must return a stable, explicit error code");
assert.ok(checkout.includes('"line_items[0][price_data][currency]": chargeCurrency'),
  "the tester reward must be charged in the verified local currency");
assert.ok(checkout.includes('"line_items[1][price_data][currency]": chargeCurrency'),
  "the Playtested fee must be charged in the verified local currency");

assert.match(quote, /getPublicUkSelfTestProcessingPreviewRule/,
  "only a self-test quote may fall back to the public UK pricing preview");
assert.match(quote, /\(!allowanceRule \|\| allowanceRule\.enabled !== true\) && selfTestQuoteOnly/,
  "unverified pricing fallback must be restricted to the authenticated developer self-test");
assert.match(quote, /payoutCountry !== "GB" \|\| chargeCurrency !== "gbp" \|\| settlementCurrency !== "gbp"/,
  "public preview must be restricted to the UK payout and GBP settlement account");
assert.match(quote, /domestic: 280,[\s\S]*eea: 250,[\s\S]*international: 315/,
  "preview must use the published UK premium-card ceiling, EEA and international rates");
assert.match(previewPricing, /previewOnly \? allowanceRule\.enabled !== false : allowanceRule\.enabled !== true/,
  "preview calculations must use a disabled rule and cannot activate a live rule");
assert.match(previewAllowance, /options: \{ allowUnverifiedPreview\?: boolean \} = \{\}/,
  "unverified fee calculations must require an explicit preview-only option");
assert.match(component, /tipQuote\.pricingPreviewOnly/,
  "My Games must disclose when the result is a public-rate preview");
assert.match(checkout, /if \(test\.tester_id === user\.id\) return reply\(403/,
  "live checkout must continue to reject self-tipping");
assert.match(checkout, /if \(await pauseState\(\)\) return reply\(503/,
  "live checkout must remain blocked while tipping is paused");

console.log("Tester-tip checkout processing-fee display tests passed.");
