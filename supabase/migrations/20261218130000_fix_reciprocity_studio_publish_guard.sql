begin;

-- Repair databases where the original public-rollout migration installed
-- a publish trigger that referenced studio_link_id on community_playtests.
-- Studio campaigns are already resolved through the canonical
-- playtested_studios.games -> game_developer_links relationship.
do $migration$
declare
  definition text;
  revised text;
  invalid_clause text := 'if new.studio_link_id is not null then return new; end if;';
begin
  definition := pg_get_functiondef(
    'private.enforce_developer_reciprocity_publish()'::regprocedure
  );

  revised := replace(definition, invalid_clause, '');

  if revised <> definition then
    execute revised;
  end if;

  definition := pg_get_functiondef(
    'private.enforce_developer_reciprocity_publish()'::regprocedure
  );

  if position(invalid_clause in lower(definition)) > 0 then
    raise exception 'Invalid studio_link_id column reference remains in the reciprocity publish trigger.';
  end if;
end
$migration$;

notify pgrst, 'reload schema';
commit;
