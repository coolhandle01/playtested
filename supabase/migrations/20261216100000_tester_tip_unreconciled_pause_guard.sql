-- Do not allow tipping to resume while any completed tip lacks verified
-- Stripe fee evidence or a completed processing-allowance reconciliation.
BEGIN;

CREATE OR REPLACE FUNCTION public.admin_list_unreconciled_tester_tips()
RETURNS TABLE (
  tip_id uuid,
  tip_created_at timestamptz,
  tip_status text,
  reconciliation_status text,
  reason text
)
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $fn$
  SELECT
    t.id,
    t.created_at,
    t.status,
    t.processing_fee_reconciliation_status,
    concat_ws('; ',
      CASE WHEN t.stripe_charge_id IS NULL THEN 'Stripe charge ID missing' END,
      CASE WHEN t.actual_processing_fee_pence IS NULL THEN 'Actual Stripe processing fee missing' END,
      CASE WHEN t.processing_fee_reconciliation_status IS DISTINCT FROM 'reconciled'
        THEN 'Processing-fee reconciliation not complete' END,
      CASE WHEN (t.processing_tester_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_tester_refund_status IS DISTINCT FROM 'not_required')
        THEN 'Tester reimbursement not complete' END,
      CASE WHEN (t.processing_developer_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_developer_refund_status IS DISTINCT FROM 'not_required')
        THEN 'Developer allowance return not complete' END,
      CASE WHEN (t.processing_application_fee_offset_status IS DISTINCT FROM 'succeeded' AND t.processing_application_fee_offset_status IS DISTINCT FROM 'not_required')
        THEN 'Application-fee offset not complete' END
    )
  FROM playtested_studios.tester_tips t
  WHERE t.status IN ('paid','partially_refunded','refunded','disputed')
    AND (
      t.stripe_charge_id IS NULL
      OR t.actual_processing_fee_pence IS NULL
      OR t.processing_fee_reconciliation_status IS DISTINCT FROM 'reconciled'
      OR (t.processing_tester_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_tester_refund_status IS DISTINCT FROM 'not_required')
      OR (t.processing_developer_refund_status IS DISTINCT FROM 'succeeded' AND t.processing_developer_refund_status IS DISTINCT FROM 'not_required')
      OR (t.processing_application_fee_offset_status IS DISTINCT FROM 'succeeded' AND t.processing_application_fee_offset_status IS DISTINCT FROM 'not_required')
    )
  ORDER BY t.created_at ASC, t.id ASC;
$fn$;

REVOKE ALL ON FUNCTION public.admin_list_unreconciled_tester_tips()
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_list_unreconciled_tester_tips()
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
