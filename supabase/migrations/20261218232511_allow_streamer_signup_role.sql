-- Accept Streamer as a normal signup preference. This does not grant featured_streamer.
-- Featured approval remains a separate Playtested-managed profile flag.

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
declare
  selected_roles text[];
begin
  select coalesce(
    array_agg(distinct role_name),
    array['player']::text[]
  )
  into selected_roles
  from unnest(
    case
      when jsonb_typeof(new.raw_user_meta_data -> 'signup_roles') = 'array'
      then array(
        select jsonb_array_elements_text(
          new.raw_user_meta_data -> 'signup_roles'
        )
      )
      else array[]::text[]
    end
  ) as role_name
  where role_name in ('player', 'tester', 'developer', 'streamer');

  if coalesce(array_length(selected_roles, 1), 0) = 0 then
    selected_roles := array['player']::text[];
  end if;

  insert into public.profiles (id, display_name, roles)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'display_name', ''),
    selected_roles
  )
  on conflict (id) do nothing;

  insert into public.wallets (user_id, balance_pence)
  values (new.id, 0)
  on conflict (user_id) do nothing;

  return new;
end;
$function$;
