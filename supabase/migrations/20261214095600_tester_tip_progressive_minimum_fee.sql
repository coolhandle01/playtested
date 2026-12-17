-- Extend the progressive Playtested fee schedule to the £3 minimum.
-- £3 = £1.00; £4 = £1.25; £5-£10 = £1.50.
-- Preserve the previously approved higher bands.
BEGIN;

DO $$
DECLARE
  v_active_count integer;
BEGIN
  SELECT count(*) INTO v_active_count
  FROM playtested_studios.tester_tip_fee_rules
  WHERE active;

  IF v_active_count <> 4 OR NOT EXISTS (
    SELECT 1
    FROM playtested_studios.tester_tip_fee_rules
    WHERE active
      AND rule_order = 1
      AND from_pence = 0
      AND to_pence = 1000
      AND fee_type = 'fixed'
      AND fee_value = 150
  ) THEN
    RAISE EXCEPTION 'Unexpected active tester tip fee schedule; refusing to overwrite it.';
  END IF;
END;
$$;

-- Move existing rows out of the way to preserve the unique rule_order constraint.
UPDATE playtested_studios.tester_tip_fee_rules
SET rule_order = rule_order + 100
WHERE active;

UPDATE playtested_studios.tester_tip_fee_rules
SET rule_order = 1,
    from_pence = 0,
    to_pence = 300,
    fee_type = 'fixed',
    fee_value = 100,
    description = '£1.00 fixed fee for tips from £3.00'
WHERE active AND rule_order = 101;

UPDATE playtested_studios.tester_tip_fee_rules
SET rule_order = 4
WHERE active AND rule_order = 102;

UPDATE playtested_studios.tester_tip_fee_rules
SET rule_order = 5
WHERE active AND rule_order = 103;

UPDATE playtested_studios.tester_tip_fee_rules
SET rule_order = 6
WHERE active AND rule_order = 104;

INSERT INTO playtested_studios.tester_tip_fee_rules
  (rule_order, from_pence, to_pence, fee_type, fee_value, description, active)
VALUES
  (2, 300, 500, 'percentage', 2500, '25% of the portion between £3.00 and £5.00', true),
  (3, 500, 1000, 'percentage', 0, 'No additional fee between £5.00 and £10.00', true);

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
