begin;

-- The first paid-unlock rollout replaced the original placeholder with a
-- fixed GBP message. Regional checkout now prices in the selected card
-- currency, so the race-safe publish guard must no longer mention GBP.
do $patch$
declare
  v_definition text;
  v_revised text;
  v_new text := 'Use the one-time campaign unlock option to publish one additional campaign.';
begin
  v_definition := pg_get_functiondef('private.enforce_developer_reciprocity_publish()'::regprocedure);
  v_revised := replace(
    v_definition,
    'Pay £6.99 for a one-time unlock of one additional campaign.',
    v_new
  );
  v_revised := replace(
    v_revised,
    'A £6.99 one-time unlock will be available soon.',
    v_new
  );
  if v_revised = v_definition and position(v_new in v_definition) = 0 then
    raise exception 'Could not locate the existing campaign reciprocity error wording.';
  end if;
  if v_revised <> v_definition then
    execute v_revised;
  end if;
end
$patch$;

commit;
