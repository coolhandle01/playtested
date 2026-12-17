export const DEVELOPER_RECIPROCITY_CARD_CURRENCY = Object.freeze({
  GB: "gbp",
  FR: "eur",
  US: "usd",
  CA: "cad",
});

export function roundToNearestEnding99(amountMinor) {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new Error("The converted campaign unlock price is invalid.");
  }
  const lowerEnding = Math.floor((amountMinor - 99) / 100) * 100 + 99;
  const upperEnding = lowerEnding + 100;
  if (lowerEnding < 99) return upperEnding;
  return amountMinor - lowerEnding >= upperEnding - amountMinor
    ? upperEnding
    : lowerEnding;
}

export function calculateCampaignUnlockLocalPrice(baseGbpMinor, gbpToLocalRate) {
  if (!Number.isSafeInteger(baseGbpMinor) || baseGbpMinor <= 0 ||
      !Number.isFinite(gbpToLocalRate) || gbpToLocalRate <= 0) {
    throw new Error("A valid campaign unlock amount and verified exchange rate are required.");
  }
  // FX is stored at numeric(20,10) in Postgres. Use the same decimal
  // precision and integer arithmetic here so browser quote and database
  // validation cannot disagree by one minor unit at an integer boundary.
  const rateFixed = gbpToLocalRate.toFixed(10);
  const [whole, fraction = ""] = rateFixed.split(".");
  const scale = 10n ** 10n;
  const rateScaled = BigInt(whole) * scale + BigInt(fraction.padEnd(10, "0"));
  const numerator = BigInt(baseGbpMinor) * rateScaled;
  const convertedMinor = Number((numerator + scale - 1n) / scale);
  if (!Number.isSafeInteger(convertedMinor)) {
    throw new Error("The converted campaign unlock price is outside the supported range.");
  }
  return roundToNearestEnding99(convertedMinor);
}
