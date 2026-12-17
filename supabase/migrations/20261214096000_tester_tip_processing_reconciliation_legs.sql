-- Track each processing-allowance refund leg independently.
-- This migration is schema groundwork only; it does not issue Stripe refunds.
BEGIN;

ALTER TABLE playtested_studios.tester_tips
  ADD COLUMN IF NOT EXISTS processing_tester_refund_status text NOT NULL DEFAULT 'not_started'
    CHECK (processing_tester_refund_status IN ('not_started','pending','succeeded','failed','manual_review')),
  ADD COLUMN IF NOT EXISTS processing_tester_refund_id text,
  ADD COLUMN IF NOT EXISTS processing_developer_refund_status text NOT NULL DEFAULT 'not_started'
    CHECK (processing_developer_refund_status IN ('not_started','pending','succeeded','failed','manual_review')),
  ADD COLUMN IF NOT EXISTS processing_developer_refund_id text,
  ADD COLUMN IF NOT EXISTS processing_application_fee_offset_status text NOT NULL DEFAULT 'not_started'
    CHECK (processing_application_fee_offset_status IN ('not_started','pending','succeeded','failed','manual_review')),
  ADD COLUMN IF NOT EXISTS processing_application_fee_offset_id text,
  ADD COLUMN IF NOT EXISTS processing_reconciliation_updated_at timestamptz;

ALTER TABLE playtested_studios.tester_tips
  ADD CONSTRAINT tester_tips_processing_tester_refund_id_check
    CHECK (processing_tester_refund_id IS NULL OR processing_tester_refund_id ~ '^fr_[A-Za-z0-9_]+$'),
  ADD CONSTRAINT tester_tips_processing_developer_refund_id_check
    CHECK (processing_developer_refund_id IS NULL OR processing_developer_refund_id ~ '^re_[A-Za-z0-9_]+$'),
  ADD CONSTRAINT tester_tips_processing_application_fee_offset_id_check
    CHECK (processing_application_fee_offset_id IS NULL OR processing_application_fee_offset_id ~ '^fr_[A-Za-z0-9_]+$');

-- Historical rows predate allowance reconciliation. Do not imply that their
-- three-leg workflow was completed by assigning success to any leg.
COMMENT ON COLUMN playtested_studios.tester_tips.processing_tester_refund_status IS
  'State of the application-fee refund that reimburses the tester for actual Stripe processing costs.';
COMMENT ON COLUMN playtested_studios.tester_tips.processing_developer_refund_status IS
  'State of the connected-account charge refund returning unused processing allowance to the developer.';
COMMENT ON COLUMN playtested_studios.tester_tips.processing_application_fee_offset_status IS
  'State of the matching platform application-fee refund for the developer allowance return.';

NOTIFY pgrst,'reload schema';
COMMIT;
