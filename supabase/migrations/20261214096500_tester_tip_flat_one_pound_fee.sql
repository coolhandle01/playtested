-- Carry the approved sandbox Playtested margin schedule into production.
-- Stripe processing and FX are disclosed separately through the developer-funded
-- allowance. The fee retained by Playtested scales with the tip amount.
-- Preserve all previous fee rules as inactive history.
BEGIN;

DO $$
DECLARE
  v_active_count integer;
  v_order_offset integer;
BEGIN
  SELECT count(*) INTO v_active_count
  FROM playtested_studios.tester_tip_fee_rules
  WHERE active;

  -- Idempotent re-run: the approved target schedule is already active.
  IF v_active_count = 3
     AND EXISTS (
       SELECT 1 FROM playtested_studios.tester_tip_fee_rules
       WHERE active AND rule_order = 1 AND from_pence = 0
         AND to_pence = 500 AND fee_type = 'fixed' AND fee_value = 140
     )
     AND EXISTS (
       SELECT 1 FROM playtested_studios.tester_tip_fee_rules
       WHERE active AND rule_order = 2 AND from_pence = 500
         AND to_pence = 1000 AND fee_type = 'percentage' AND fee_value = 200
     )
     AND EXISTS (
       SELECT 1 FROM playtested_studios.tester_tip_fee_rules
       WHERE active AND rule_order = 3 AND from_pence = 1000
         AND to_pence IS NULL AND fee_type = 'percentage' AND fee_value = 400
     ) THEN
    NULL;
  ELSE
    -- This is the exact six-band result of the preceding production migration
    -- 20261214095600. Refuse to replace any other active schedule.
    IF v_active_count <> 6
       OR NOT EXISTS (
         SELECT 1 FROM playtested_studios.tester_tip_fee_rules
         WHERE active AND rule_order = 1 AND from_pence = 0
           AND to_pence = 300 AND fee_type = 'fixed' AND fee_value = 100
       )
       OR NOT EXISTS (
         SELECT 1 FROM playtested_studios.tester_tip_fee_rules
         WHERE active AND rule_order = 2 AND from_pence = 300
           AND to_pence = 500 AND fee_type = 'percentage' AND fee_value = 2500
       )
       OR NOT EXISTS (
         SELECT 1 FROM playtested_studios.tester_tip_fee_rules
         WHERE active AND rule_order = 3 AND from_pence = 500
           AND to_pence = 1000 AND fee_type = 'percentage' AND fee_value = 0
       )
       OR NOT EXISTS (
         SELECT 1 FROM playtested_studios.tester_tip_fee_rules
         WHERE active AND rule_order = 4 AND from_pence = 1000
           AND to_pence = 1500 AND fee_type = 'percentage' AND fee_value = 2000
       )
       OR NOT EXISTS (
         SELECT 1 FROM playtested_studios.tester_tip_fee_rules
         WHERE active AND rule_order = 5 AND from_pence = 1500
           AND to_pence = 2500 AND fee_type = 'percentage' AND fee_value = 500
       )
       OR NOT EXISTS (
         SELECT 1 FROM playtested_studios.tester_tip_fee_rules
         WHERE active AND rule_order = 6 AND from_pence = 2500
           AND to_pence IS NULL AND fee_type = 'percentage' AND fee_value = 1000
       ) THEN
      RAISE EXCEPTION 'Unexpected active tester-tip fee schedule; refusing to overwrite it.';
    END IF;

    -- Move active rows above every existing rule_order and retain them inactive.
    -- This avoids collisions with both active and historic rows.
    SELECT COALESCE(MAX(rule_order), 0) + 1000
    INTO v_order_offset
    FROM playtested_studios.tester_tip_fee_rules;

    UPDATE playtested_studios.tester_tip_fee_rules
    SET rule_order = rule_order + v_order_offset,
        active = false
    WHERE active;

    INSERT INTO playtested_studios.tester_tip_fee_rules
      (rule_order, from_pence, to_pence, fee_type, fee_value, description, active)
    VALUES
      (1, 0, 500, 'fixed', 140,
       '£1.40 Playtested fee through £5.00', true),
      (2, 500, 1000, 'percentage', 200,
       '2% of the portion between £5.00 and £10.00', true),
      (3, 1000, NULL, 'percentage', 400,
       '4% of the portion above £10.00', true);
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION playtested_studios.calculate_tester_tip_fee_pence(p_tip_amount_pence integer)
RETURNS integer
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_rule record;
  v_fee integer := 0;
  v_portion integer;
BEGIN
  IF p_tip_amount_pence IS NULL OR p_tip_amount_pence NOT BETWEEN 300 AND 3000 THEN
    RAISE EXCEPTION 'Tip must be between £3 and £30.';
  END IF;

  FOR v_rule IN
    SELECT rule_order,from_pence,to_pence,fee_type,fee_value
    FROM playtested_studios.tester_tip_fee_rules
    WHERE active
    ORDER BY rule_order
  LOOP
    IF v_rule.fee_type = 'fixed' THEN
      IF p_tip_amount_pence > v_rule.from_pence THEN
        v_fee := v_fee + v_rule.fee_value;
      END IF;
    ELSE
      v_portion := greatest(0,
        least(p_tip_amount_pence,coalesce(v_rule.to_pence,p_tip_amount_pence))
        - v_rule.from_pence
      );
      IF v_portion > 0 THEN
        v_fee := v_fee + ((v_portion * v_rule.fee_value + 5000) / 10000);
      END IF;
    END IF;
  END LOOP;

  RETURN v_fee;
END;
$function$;

REVOKE ALL ON FUNCTION playtested_studios.calculate_tester_tip_fee_pence(integer)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION playtested_studios.calculate_tester_tip_fee_pence(integer)
TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
