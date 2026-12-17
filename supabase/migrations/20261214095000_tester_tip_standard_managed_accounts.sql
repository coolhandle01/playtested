-- Add a separate Stripe-managed Standard account mapping without altering existing Express accounts.
BEGIN;

ALTER TABLE playtested_studios.tester_stripe_accounts
  ADD COLUMN IF NOT EXISTS standard_merchant_stripe_account_id text,
  ADD COLUMN IF NOT EXISTS standard_merchant_status text NOT NULL DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS standard_merchant_details_submitted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS standard_merchant_requirements_due jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS standard_merchant_created_at timestamptz,
  ADD COLUMN IF NOT EXISTS standard_merchant_updated_at timestamptz;

ALTER TABLE playtested_studios.tester_stripe_accounts
  ADD CONSTRAINT tester_stripe_accounts_standard_merchant_status_check
  CHECK (standard_merchant_status IN ('not_started','pending','active','restricted','disabled'));

ALTER TABLE playtested_studios.tester_stripe_accounts
  ADD CONSTRAINT tester_stripe_accounts_standard_merchant_account_id_check
  CHECK (standard_merchant_stripe_account_id IS NULL OR (
    left(standard_merchant_stripe_account_id, 5) = 'acct_'
    AND length(standard_merchant_stripe_account_id) > 5
    AND translate(substring(standard_merchant_stripe_account_id FROM 6),
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', '') = ''
  ));

CREATE UNIQUE INDEX IF NOT EXISTS tester_stripe_accounts_standard_merchant_account_id_uidx
  ON playtested_studios.tester_stripe_accounts(standard_merchant_stripe_account_id)
  WHERE standard_merchant_stripe_account_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.tester_tip_get_standard_merchant_account(p_tester_id uuid)
RETURNS TABLE(merchant_stripe_account_id text, merchant_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT a.standard_merchant_stripe_account_id, a.standard_merchant_status
  FROM playtested_studios.tester_stripe_accounts a
  WHERE a.tester_id = p_tester_id;
$fn$;

CREATE OR REPLACE FUNCTION public.tester_tip_save_standard_merchant_account(
  p_tester_id uuid, p_stripe_account_id text
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_tester_id IS NULL OR p_stripe_account_id IS NULL
     OR left(p_stripe_account_id, 5) <> 'acct_' OR length(p_stripe_account_id) <= 5
     OR translate(substring(p_stripe_account_id FROM 6),
       'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789', '') <> '' THEN
    RAISE EXCEPTION 'Invalid Stripe Standard Merchant account mapping.';
  END IF;

  INSERT INTO playtested_studios.tester_stripe_accounts (
    tester_id, standard_merchant_stripe_account_id, standard_merchant_status,
    standard_merchant_created_at, standard_merchant_updated_at
  ) VALUES (p_tester_id, p_stripe_account_id, 'pending', clock_timestamp(), clock_timestamp())
  ON CONFLICT (tester_id) DO UPDATE
  SET standard_merchant_stripe_account_id = EXCLUDED.standard_merchant_stripe_account_id,
      standard_merchant_status = 'pending',
      standard_merchant_created_at = coalesce(
        playtested_studios.tester_stripe_accounts.standard_merchant_created_at, clock_timestamp()
      ),
      standard_merchant_updated_at = clock_timestamp()
  WHERE playtested_studios.tester_stripe_accounts.standard_merchant_stripe_account_id IS NULL;

  IF NOT EXISTS (
    SELECT 1 FROM playtested_studios.tester_stripe_accounts
    WHERE tester_id = p_tester_id
      AND standard_merchant_stripe_account_id = p_stripe_account_id
  ) THEN
    RAISE EXCEPTION 'A different Stripe Standard Merchant account is already linked.';
  END IF;
END;
$fn$;

-- New tips must use Standard accounts. Legacy Express IDs remain available for historical reconciliation.
CREATE OR REPLACE FUNCTION public.tester_tip_get_merchant_account(p_tester_id uuid)
RETURNS TABLE(merchant_stripe_account_id text, merchant_status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO ''
AS $fn$
  SELECT a.standard_merchant_stripe_account_id, a.standard_merchant_status
  FROM playtested_studios.tester_stripe_accounts a
  WHERE a.tester_id = p_tester_id;
$fn$;

CREATE OR REPLACE FUNCTION public.tester_tip_update_merchant_account_status(
  p_tester_id uuid, p_status text, p_details_submitted boolean, p_requirements_due jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
BEGIN
  IF p_status NOT IN ('pending','active','restricted','disabled') THEN
    RAISE EXCEPTION 'Invalid Stripe Standard Merchant status.';
  END IF;
  UPDATE playtested_studios.tester_stripe_accounts
  SET standard_merchant_status = p_status,
      standard_merchant_details_submitted = coalesce(p_details_submitted, false),
      standard_merchant_requirements_due = coalesce(p_requirements_due, '[]'::jsonb),
      standard_merchant_updated_at = clock_timestamp()
  WHERE tester_id = p_tester_id AND standard_merchant_stripe_account_id IS NOT NULL;
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_get_standard_merchant_account(uuid),
  public.tester_tip_save_standard_merchant_account(uuid,text),
  public.tester_tip_update_merchant_account_status(uuid,text,boolean,jsonb)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_get_standard_merchant_account(uuid),
  public.tester_tip_save_standard_merchant_account(uuid,text),
  public.tester_tip_update_merchant_account_status(uuid,text,boolean,jsonb)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
