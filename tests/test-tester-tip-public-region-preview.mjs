import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { estimatePublicRegionStripeFees, getPublicRegionSelfTestProcessingPreviewRule } from "../lib/tester-tips/public-region-preview.mjs";

const cases = [
  ["GB", "gbp", "gbp", "domestic", 280, 20],
  ["GB", "gbp", "gbp", "eea", 250, 20],
  ["GB", "gbp", "gbp", "international", 315, 20],
  ["FR", "eur", "eur", "eea", 280, 25],
  ["FR", "eur", "eur", "uk", 250, 25],
  ["FR", "eur", "eur", "international", 315, 25],
  ["US", "usd", "usd", "domestic", 290, 30],
  ["US", "usd", "usd", "international", 440, 30],
  ["CA", "cad", "cad", "domestic", 290, 30],
  ["CA", "cad", "cad", "international", 370, 30],
];

// Exercise every selected card-origin / tester-payout-region combination.
// FR is the representative EUR / EEA card and payout selection.
const currencyByPayout = { GB: "gbp", FR: "eur", US: "usd", CA: "cad" };
const originByPayoutAndCard = {
  GB: { GB: "domestic", FR: "eea", US: "international", CA: "international" },
  FR: { GB: "uk", FR: "eea", US: "international", CA: "international" },
  US: { GB: "international", FR: "international", US: "domestic", CA: "international" },
  CA: { GB: "international", FR: "international", US: "international", CA: "domestic" },
};
for (const [payoutCountry, cardOrigins] of Object.entries(originByPayoutAndCard)) {
  for (const [cardCountry, pricingGroup] of Object.entries(cardOrigins)) {
    const currency = currencyByPayout[payoutCountry];
    const rule = getPublicRegionSelfTestProcessingPreviewRule(
      payoutCountry, currency, currency, pricingGroup,
    );
    assert.ok(rule, `missing rule for card ${cardCountry} to payout ${payoutCountry} (${pricingGroup})`);
    assert.equal(rule.enabled, false);
    assert.equal(rule.verification_reference, null);
  }
}

for (const [country, currency, settlement, origin, rate, fixed] of cases) {
  const rule = getPublicRegionSelfTestProcessingPreviewRule(
    country, currency, settlement, origin,
  );
  assert.ok(rule, `missing preview rule for ${country}/${origin}`);
  assert.equal(rule.processing_rate_bps, rate);
  assert.equal(rule.processing_fixed_pence, fixed);
  assert.equal(rule.enabled, false);
  assert.equal(rule.verification_reference, null);
  assert.equal(rule.fx_rate_bps, 0);
  assert.equal(rule.fx_fixed_pence, 0);
  assert.ok(rule.public_pricing_source_url.startsWith("https://stripe.com/"));
}

assert.equal(getPublicRegionSelfTestProcessingPreviewRule("GB", "gbp", "eur", "domestic"), null);
assert.equal(getPublicRegionSelfTestProcessingPreviewRule("US", "usd", "usd", "eea"), null);
assert.equal(getPublicRegionSelfTestProcessingPreviewRule("CA", "cad", "cad", "uk"), null);
assert.equal(getPublicRegionSelfTestProcessingPreviewRule("DE", "eur", "eur", "domestic"), null);
const ukDomestic = getPublicRegionSelfTestProcessingPreviewRule("GB", "gbp", "gbp", "domestic");
const usInternational = getPublicRegionSelfTestProcessingPreviewRule("US", "usd", "usd", "international");
const caDomestic = getPublicRegionSelfTestProcessingPreviewRule("CA", "cad", "cad", "domestic");
assert.deepEqual(estimatePublicRegionStripeFees(1204, ukDomestic), {
  processingFeeMinor: 54,
  fxFeeMinor: 0,
});
assert.deepEqual(estimatePublicRegionStripeFees(1200, usInternational), {
  processingFeeMinor: 83,
  fxFeeMinor: 0,
});
assert.deepEqual(estimatePublicRegionStripeFees(1293, caDomestic), {
  processingFeeMinor: 68,
  fxFeeMinor: 0,
});
assert.throws(() => estimatePublicRegionStripeFees(0, ukDomestic));
assert.throws(() => estimatePublicRegionStripeFees(1200, { processing_rate_bps: -1 }));

const quoteRoute = await readFile(new URL("../app/api/tester-tips/quote/route.ts", import.meta.url), "utf8");
const checkoutRoute = await readFile(new URL("../app/api/tester-tips/checkout/route.ts", import.meta.url), "utf8");
const feedbackUi = await readFile(new URL("../app/components/FeedbackUsefulness.tsx", import.meta.url), "utf8");
const ecbFx = await readFile(new URL("../lib/tester-tips/ecb-fx.ts", import.meta.url), "utf8");
assert.match(quoteRoute, /adminPreviewRequested = params\.get\("adminPreview"\) === "1"/);
assert.match(quoteRoute, /import \{ requireAdmin \} from "@\/lib\/admin-server"/);
assert.match(quoteRoute, /const adminPreviewAuth = adminPreviewRequested \? await requireAdmin\(\) : null/);
assert.match(quoteRoute, /adminPreviewRequested && adminPreviewAuth\?\.status !== 200/);
assert.match(quoteRoute, /campaign\.developer_id !== user\.id && !adminPreviewAuthorized/);
// An admin preview must bypass the tester self-test guard too, including when
// the signed-in admin is the tester on the feedback row being simulated.
assert.match(quoteRoute, /!adminPreviewAuthorized && selfTestQuoteOnly && !currencyOnly && !selfTestQuoteRequested/);
assert.match(quoteRoute, /!adminPreviewAuthorized && !selfTestQuoteOnly && selfTestQuoteRequested/);
assert.match(quoteRoute, /selfTestQuoteOnly: selfTestQuoteOnly && !adminPreviewAuthorized/);
assert.match(quoteRoute, /!profile\?\.roles\?\.includes\("developer"\) && !adminPreviewAuthorized/);
assert.match(quoteRoute, /if \(!TESTER_TIP_CARD_COUNTRY_ESTIMATES\.includes\(cardCountry as TesterTipCardCountryEstimate\)\)/);
assert.match(quoteRoute, /if \(previewPayoutCountry && \(selfTestQuoteOnly \|\| adminPreviewRequested\)\)/);
assert.match(quoteRoute, /adminPreviewAuthorized\s*\? await getAdminPreviewMinimumRetainedMarginQuote\(simulatedCurrency\)/);
assert.match(quoteRoute, /minimumMarginFxReferenceDate: developerMarginQuote\.fxReferenceDate/);
assert.match(quoteRoute, /minimumMarginFxBufferBps: developerMarginQuote\.fxBufferBps/);
assert.match(ecbFx, /getBundledEcbTesterTipMinimumMarginQuote/);
assert.match(ecbFx, /BUNDLED_ECB_REFERENCE_DATE = "2026-12-16"/);
assert.match(ecbFx, /getAdminPreviewMinimumRetainedMarginQuote/);
assert.match(quoteRoute, /adminPreviewRequested && !previewPayoutCountry/);
assert.match(feedbackUi, /params\.set\("adminPreview", "1"\)/);
assert.match(feedbackUi, /quoteParams\.set\("adminPreview", "1"\)/);
assert.match(quoteRoute, /!selfTestQuoteOnly && selfTestQuoteRequested/);
assert.match(quoteRoute, /estimatedStripeProcessingFeeMinor/);
assert.match(quoteRoute, /estimatedStripeFxFeeMinor/);
assert.match(quoteRoute, /simulatedPayoutCountry: true/);
assert.match(quoteRoute, /pricingPreviewOnly: true/);
assert.match(feedbackUi, /Simulated tester payout location/);
assert.match(feedbackUi, /Admin-only, quote-only simulation/);
assert.match(feedbackUi, /Live ECB feed did not respond; using the dated fallback/);
assert.match(feedbackUi, /Estimated Stripe card processing fee/);
assert.doesNotMatch(feedbackUi, /Processing and FX allowance added to total/);
assert.match(feedbackUi, /const adminRegionPreviewMode = privateSandboxMode \|\| tipSelfTestQuoteOnly/);
assert.match(feedbackUi, /if \(privateSandboxMode \|\| tipSelfTestQuoteOnly\)/);
assert.doesNotMatch(feedbackUi, /playtested-preview\.onrender\.com\/api\/tester-tips\/sandbox\/checkout/);
assert.match(feedbackUi, /currencyOnly: "1"/);
assert.match(feedbackUi, /currencyOnly: "1"[\s\S]{0,80}cardCountry: cardCountryEstimate/);
assert.match(feedbackUi, /developerCurrency: tipCurrency/);
assert.match(quoteRoute, /getTesterTipDeveloperCurrencyForCardOrigin\(cardCountry as TesterTipCardCountryEstimate\)/);
assert.match(quoteRoute, /convertDeveloperTipToPayoutCurrency\(tipAmountPence, developerRate, payoutRate\)/);
assert.match(feedbackUi, /The tester receives the converted amount in/);
assert.match(ecbFx, /AbortSignal\.timeout\(15000\)/);
assert.match(ecbFx, /ECB_QUOTES_CACHE_TTL_MS = 6 \* 60 \* 60 \* 1000/);
assert.match(ecbFx, /ecbQuotesFetchInFlight/);
assert.match(feedbackUi, /previewPayoutCountry/);
assert.match(checkoutRoute, /admin_get_tester_tipping_pause_state/);
assert.match(checkoutRoute, /is_paused/);
assert.match(checkoutRoute, /test\.tester_id === user\.id/);

console.log("Multi-region quote-only pricing matrix and safety boundary tests passed.");
