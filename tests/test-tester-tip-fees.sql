-- Run after the tester-tip foundation, progressive-minimum and scaled-margin migrations.
DO $$
DECLARE
  cases integer[][] := ARRAY[
    ARRAY[300,140],
    ARRAY[400,140],
    ARRAY[500,140],
    ARRAY[1000,150],
    ARRAY[1500,170],
    ARRAY[2000,190],
    ARRAY[2500,210],
    ARRAY[3000,230]
  ];
  item integer[];
  rejected boolean := false;
  actual integer;
BEGIN
  FOREACH item SLICE 1 IN ARRAY cases LOOP
    SELECT playtested_studios.calculate_tester_tip_fee_pence(item[1]) INTO actual;
    IF actual <> item[2] THEN
      RAISE EXCEPTION 'Tip fee test failed: tip % expected % but got %',
        item[1], item[2], actual;
    END IF;
  END LOOP;

  BEGIN
    PERFORM playtested_studios.calculate_tester_tip_fee_pence(299);
  EXCEPTION WHEN OTHERS THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Tip fee test failed: £2.99 should be rejected.';
  END IF;

  rejected := false;
  BEGIN
    PERFORM playtested_studios.calculate_tester_tip_fee_pence(3001);
  EXCEPTION WHEN OTHERS THEN
    rejected := true;
  END;
  IF NOT rejected THEN
    RAISE EXCEPTION 'Tip fee test failed: £30.01 should be rejected.';
  END IF;
END;
$$;
