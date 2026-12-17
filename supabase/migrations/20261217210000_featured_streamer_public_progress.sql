create or replace function public.get_featured_streamer_progress(p_slug text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with streamer as (
    select s.slug, s.display_name,
      coalesce(x.total_xp, 0)::integer as total_xp,
      coalesce(a.awards, '[]'::jsonb) as awards
    from public.m27_streamer_partners s
    left join lateral (
      select sum(xp_amount)::integer as total_xp
      from public.m27_streamer_xp_awards
      where streamer_slug = s.slug and user_id = s.claimed_user_id
    ) x on true
    left join lateral (
      select jsonb_agg(jsonb_build_object(
        'xp_amount', xp_amount, 'description', description, 'created_at', created_at
      ) order by created_at desc) as awards
      from (
        select xp_amount, description, created_at
        from public.m27_streamer_xp_awards
        where streamer_slug = s.slug and user_id = s.claimed_user_id
        order by created_at desc limit 20
      ) recent_awards
    ) a on true
    where s.slug = lower(btrim(coalesce(p_slug, ''))) and s.active
  ), progress as (
    select *,
      case
        when total_xp < 25 then 1
        when total_xp < 125 then 2
        when total_xp < 275 then 3
        when total_xp < 475 then 4
        when total_xp < 725 then 5
        else 6 + floor((total_xp - 725) / 250)::integer
      end as current_level
    from streamer
  )
  select jsonb_build_object(
    'display_name', display_name, 'slug', slug, 'xp', total_xp,
    'level', current_level,
    'next_level_xp', case
      when total_xp < 25 then 25
      when total_xp < 125 then 125
      when total_xp < 275 then 275
      when total_xp < 475 then 475
      when total_xp < 725 then 725
      else 725 + (floor((total_xp - 725) / 250) + 1) * 250
    end,
    'is_preview', false, 'awards', awards
  )
  from progress;
$function$;

revoke all on function public.get_featured_streamer_progress(text) from public;
grant execute on function public.get_featured_streamer_progress(text) to anon, authenticated;
