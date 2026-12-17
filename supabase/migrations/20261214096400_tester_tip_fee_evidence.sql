-- Target approximately £1 retained by Playtested on each successful tip.
-- Developer-funded allowance covers Stripe processing and expected FX; the
-- webhook can absorb only any small allowance overrun above this £1 floor.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  ADD COLUMN IF NOT EXISTS actual_processing_fee_settlement_minor integer
    CHECK (actual_processing_fee_settlement_minor IS NULL OR actual_processing_fee_settlement_minor >= 0),
  ADD COLUMN IF NOT EXISTS actual_fx_fee_settlement_minor integer
    CHECK (actual_fx_fee_settlement_minor IS NULL OR actual_fx_fee_settlement_minor >= 0),
  ADD COLUMN IF NOT EXISTS fee_settlement_currency char(3)
    CHECK (fee_settlement_currency IS NULL OR fee_settlement_currency ~ '^[a-z]{3}$'),
  ADD COLUMN IF NOT EXISTS fee_exchange_rate numeric(18,8)
    CHECK (fee_exchange_rate IS NULL OR fee_exchange_rate > 0),
  ADD COLUMN IF NOT EXISTS platform_fee_retained_pence integer NOT NULL DEFAULT 0
    CHECK (platform_fee_retained_pence >= 0);

COMMENT ON COLUMN playtested_studios.tester_tips.platform_fee_retained_pence IS
  'Playtested fee remaining after verified Stripe costs, with an intended minimum of 100 pence.';
COMMENT ON COLUMN playtested_studios.tester_tips.actual_processing_fee_settlement_minor IS
  'Raw Stripe card-processing fee in BalanceTransaction settlement currency minor units.';
COMMENT ON COLUMN playtested_studios.tester_tips.actual_fx_fee_settlement_minor IS
  'Raw Stripe FX/conversion fee in BalanceTransaction settlement currency minor units.';

-- Do not seed or enable published-list-price estimates as production rates.
-- Account-specific Connect pricing, FX and corridor eligibility remain unverified.
-- The checkout quote route therefore remains blocked until a verified rule is
-- configured through the authorised admin process.

NOTIFY pgrst, 'reload schema';
COMMIT;
