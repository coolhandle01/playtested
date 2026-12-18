-- Preserve Playtested-managed Featured Streamer status when users save account roles.
-- The featured_streamer flag is intentionally not self-selectable through the account page.

create or replace function public.update_my_roles(p_roles text[])
returns text[]
language plpgsql
security definer
set search_path to ''
as $function$
declare
  cleaned_roles text[];
  preserve_featured_streamer boolean := false;
begin
  if auth.uid() is null then
    raise exception 'You must be signed in.';
  end if;

  if p_roles is null or cardinality(p_roles) = 0 then
    raise exception 'Select at least one role.';
  end if;

  if exists (
    select 1
    from unnest(p_roles) as input(role_name)
    where role_name is null
       or role_name not in ('player', 'tester', 'developer')
  ) then
    raise exception 'Invalid role selection.';
  end if;

  select coalesce(
    coalesce(profiles.roles, '{}'::text[]) @> array['featured_streamer']::text[],
    false
  )
  into preserve_featured_streamer
  from public.profiles
  where id = auth.uid();

  select array_agg(distinct role_name order by role_name)
  into cleaned_roles
  from (
    select role_name
    from unnest(p_roles) as input(role_name)
    union
    select 'featured_streamer'::text
    where preserve_featured_streamer
  ) as retained_roles;

  update public.profiles
  set roles = cleaned_roles
  where id = auth.uid();

  if not found then
    raise exception 'Your account profile could not be found.';
  end if;

  return cleaned_roles;
end;
$function$;
