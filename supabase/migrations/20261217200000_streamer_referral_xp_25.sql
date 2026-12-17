begin;

-- The agreed Featured Streamer referral reward is 25 XP per recruited registration.
-- Backfill every existing referral award from the former 5 XP amount.
update public.m27_streamer_xp_awards
set xp_amount = 25
where award_type = 'referred_registration'
  and xp_amount <> 25;

create or replace function public._award_streamer_referral_signup()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  partner public.m27_streamer_partners%rowtype;
begin
  select *
  into partner
  from public.m27_streamer_partners
  where slug = new.streamer_slug
    and active;

  if partner.claimed_user_id is not null
    and partner.claimed_user_id <> new.user_id then
    perform public._award_streamer_xp(
      partner.slug,
      partner.claimed_user_id,
      25,
      'referred_registration',
      new.user_id,
      'Tester recruited'
    );
  end if;

  return new;
end;
$function$;

revoke all on function public._award_streamer_referral_signup()
  from public, anon, authenticated;

commit;
