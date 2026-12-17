-- Keep customer charge refunds and platform application-fee refunds distinct.
BEGIN;

CREATE TABLE IF NOT EXISTS playtested_studios.tester_tip_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tester_tip_id uuid NOT NULL REFERENCES playtested_studios.tester_tips(id) ON DELETE RESTRICT,
  refund_kind text NOT NULL CHECK (refund_kind IN ('customer_charge','platform_application_fee')),
  stripe_refund_id text NOT NULL UNIQUE,
  stripe_parent_id text NOT NULL,
  amount_pence integer NOT NULL CHECK (amount_pence > 0),
  currency text NOT NULL CHECK (currency ~ '^[a-z]{3}$'),
  refund_status text NOT NULL CHECK (refund_status IN ('pending','succeeded','failed','canceled')),
  purpose text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (
    (refund_kind = 'customer_charge' AND stripe_refund_id ~ '^re_[A-Za-z0-9_]+$' AND stripe_parent_id ~ '^ch_[A-Za-z0-9_]+$')
    OR
    (refund_kind = 'platform_application_fee' AND stripe_refund_id ~ '^fr_[A-Za-z0-9_]+$' AND stripe_parent_id ~ '^fee_[A-Za-z0-9_]+$')
  )
);

CREATE INDEX IF NOT EXISTS tester_tip_refunds_tip_created_idx
  ON playtested_studios.tester_tip_refunds(tester_tip_id, created_at DESC);

ALTER TABLE playtested_studios.tester_tip_refunds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON playtested_studios.tester_tip_refunds FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.tester_tip_record_refund_event(
  p_tip_id uuid,
  p_refund_kind text,
  p_stripe_refund_id text,
  p_stripe_parent_id text,
  p_amount_pence integer,
  p_currency text,
  p_refund_status text,
  p_purpose text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO ''
AS $fn$
DECLARE
  v_existing playtested_studios.tester_tip_refunds%rowtype;
BEGIN
  IF p_tip_id IS NULL OR p_refund_kind NOT IN ('customer_charge','platform_application_fee')
     OR p_stripe_refund_id IS NULL OR p_stripe_parent_id IS NULL
     OR p_amount_pence IS NULL OR p_amount_pence <= 0
     OR p_currency IS NULL OR p_currency !~ '^[a-z]{3}$'
     OR p_refund_status NOT IN ('pending','succeeded','failed','canceled')
     OR (p_refund_kind = 'customer_charge' AND
       (p_stripe_refund_id !~ '^re_[A-Za-z0-9_]+$' OR p_stripe_parent_id !~ '^ch_[A-Za-z0-9_]+$'))
     OR (p_refund_kind = 'platform_application_fee' AND
       (p_stripe_refund_id !~ '^fr_[A-Za-z0-9_]+$' OR p_stripe_parent_id !~ '^fee_[A-Za-z0-9_]+$')) THEN
    RAISE EXCEPTION 'Invalid tester-tip refund event.';
  END IF;

  SELECT * INTO v_existing
  FROM playtested_studios.tester_tip_refunds
  WHERE stripe_refund_id = p_stripe_refund_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.tester_tip_id <> p_tip_id
       OR v_existing.refund_kind <> p_refund_kind
       OR v_existing.stripe_parent_id <> p_stripe_parent_id
       OR v_existing.amount_pence <> p_amount_pence
       OR v_existing.currency <> p_currency THEN
      RAISE EXCEPTION 'Stripe refund ID conflicts with the existing ledger entry.';
    END IF;
    UPDATE playtested_studios.tester_tip_refunds
    SET refund_status = CASE
          WHEN refund_status IN ('succeeded','failed','canceled') THEN refund_status
          ELSE p_refund_status
        END,
        purpose = coalesce(purpose,p_purpose),
        updated_at = clock_timestamp()
    WHERE stripe_refund_id = p_stripe_refund_id;
    RETURN;
  END IF;

  INSERT INTO playtested_studios.tester_tip_refunds(
    tester_tip_id,refund_kind,stripe_refund_id,stripe_parent_id,
    amount_pence,currency,refund_status,purpose
  ) VALUES (
    p_tip_id,p_refund_kind,p_stripe_refund_id,p_stripe_parent_id,
    p_amount_pence,p_currency,p_refund_status,p_purpose
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.tester_tip_record_refund_event(uuid,text,text,text,integer,text,text,text)
FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.tester_tip_record_refund_event(uuid,text,text,text,integer,text,text,text)
TO service_role;

NOTIFY pgrst,'reload schema';
COMMIT;
