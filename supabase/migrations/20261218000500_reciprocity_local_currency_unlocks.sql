begin;

alter table private.developer_reciprocity_unlock_payments
  add column if not exists card_country_estimate text not null default 'GB',
  add column if not exists fx_rate numeric(20,10) not null default 1,
  add column if not exists fx_source text not null default 'GBP_FIXED',
  add column if not exists fx_reference_date date;

alter table private.developer_reciprocity_unlock_payments
  drop constraint if exists developer_reciprocity_unlock_payments_amount_pence_check,
  drop constraint if exists developer_reciprocity_unlock_payments_currency_check;

alter table private.developer_reciprocity_unlock_payments
  add constraint developer_reciprocity_unlock_payments_amount_pence_check
    check (amount_pence > 0 and amount_pence <= 50000),
  add constraint developer_reciprocity_unlock_payments_currency_check
    check (currency in ('gbp','eur','usd','cad')),
  add constraint developer_reciprocity_unlock_payments_card_country_check
    check (card_country_estimate in ('GB','FR','US','CA')),
  add constraint developer_reciprocity_unlock_payments_fx_check
    check (
      fx_rate > 0 and length(trim(fx_source)) > 0
      and (
        (currency='gbp' and card_country_estimate='GB' and amount_pence=699
          and fx_rate=1 and fx_source='GBP_FIXED' and fx_reference_date is null)
        or
        (currency='eur' and card_country_estimate='FR' and amount_pence % 100=99
          and fx_source='ECB_EXR_DAILY_REFERENCE' and fx_reference_date is not null)
        or
        (currency='usd' and card_country_estimate='US' and amount_pence % 100=99
          and fx_source='ECB_EXR_DAILY_REFERENCE' and fx_reference_date is not null)
        or
        (currency='cad' and card_country_estimate='CA' and amount_pence % 100=99
          and fx_source='ECB_EXR_DAILY_REFERENCE' and fx_reference_date is not null)
      )
    );

-- Keep the original one-argument GBP-only RPC in place during rollout.
-- The new overload is selected by its explicit pricing arguments.
create function public.create_developer_reciprocity_unlock_payment(
  p_user_id uuid,
  p_amount_pence integer,
  p_currency text,
  p_card_country_estimate text,
  p_fx_rate numeric,
  p_fx_source text,
  p_fx_reference_date date
)
returns uuid
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_activation timestamptz;
  v_campaign_count bigint;
  v_unlock_count bigint;
  v_payment_id uuid;
  v_expected_converted integer;
  v_expected_amount integer;
  v_existing_id uuid;
  v_existing_amount integer;
  v_existing_currency text;
  v_existing_card_country text;
  v_currency text := lower(trim(coalesce(p_currency,'')));
  v_card_country text := upper(trim(coalesce(p_card_country_estimate,'')));
begin
  if auth.role() <> 'service_role' then
    raise exception 'Service role required';
  end if;
  if p_user_id is null or p_amount_pence is null or p_fx_rate is null or
     p_fx_rate <= 0 or p_fx_source is null or length(trim(p_fx_source)) = 0 then
    raise exception 'Campaign unlock pricing details are incomplete';
  end if;

  if not (
    (v_card_country='GB' and v_currency='gbp') or
    (v_card_country='FR' and v_currency='eur') or
    (v_card_country='US' and v_currency='usd') or
    (v_card_country='CA' and v_currency='cad')
  ) then
    raise exception 'The selected card region and payment currency do not match';
  end if;

  if v_currency='gbp' then
    if p_amount_pence <> 699 or p_fx_rate <> 1 or p_fx_source <> 'GBP_FIXED' or p_fx_reference_date is not null then
      raise exception 'The UK campaign unlock must be exactly GBP 6.99';
    end if;
  else
    if p_fx_source <> 'ECB_EXR_DAILY_REFERENCE' or p_fx_reference_date is null or
       p_fx_reference_date < current_date - 4 or p_fx_reference_date > current_date + 1 then
      raise exception 'The non-GBP campaign unlock FX quote is not current';
    end if;
    -- Match the numeric(20,10) FX precision used by the stored row and
    -- the client quote calculation before deriving the nearest .99 amount.
    v_expected_converted := ceil(699::numeric * round(p_fx_rate, 10))::integer;
    v_expected_amount := (floor((v_expected_converted::numeric - 99) / 100) * 100 + 99)::integer;
    if v_expected_amount < v_expected_converted and
       (v_expected_converted - v_expected_amount) >=
       (v_expected_amount + 100 - v_expected_converted) then
      v_expected_amount := v_expected_amount + 100;
    end if;
    if p_amount_pence <> v_expected_amount then
      raise exception 'The campaign unlock total does not match the current rounded regional price';
    end if;
  end if;

  if exists (
    select 1 from private.developer_reciprocity_exemptions e
    where e.user_id = p_user_id
  ) then
    raise exception 'Paid campaign unlock is not enabled for this account';
  end if;

  select activated_at into v_activation
  from private.developer_reciprocity_test_accounts
  where user_id = p_user_id and enabled = true
  for update;
  if v_activation is null then raise exception 'Paid campaign unlock is not enabled for this account'; end if;

  perform private.sync_developer_reciprocity_credits(p_user_id);
  select count(*) into v_campaign_count from private.developer_reciprocity_launches
    where user_id = p_user_id and launched_at >= v_activation;
  select count(*) into v_unlock_count from private.developer_reciprocity_credits
    where user_id = p_user_id and consumed_campaign_id is null;
  if v_campaign_count = 0 then raise exception 'Your first campaign after activation is free'; end if;
  if v_unlock_count > 0 then raise exception 'You already have an available campaign unlock'; end if;

  select id,amount_pence,currency,card_country_estimate
    into v_existing_id,v_existing_amount,v_existing_currency,v_existing_card_country
  from private.developer_reciprocity_unlock_payments
  where user_id = p_user_id and status in ('pending','checkout_created')
    and created_at > now() - interval '35 minutes'
  order by created_at desc limit 1 for update;
  if v_existing_id is not null then
    if v_existing_amount=p_amount_pence and v_existing_currency=v_currency and
       v_existing_card_country=v_card_country then
      return v_existing_id;
    end if;
    raise exception 'An earlier campaign unlock Checkout is still open. Complete it or let it expire before choosing another card region.';
  end if;

  insert into private.developer_reciprocity_unlock_payments(
    user_id,amount_pence,currency,card_country_estimate,fx_rate,fx_source,fx_reference_date
  )
  values (
    p_user_id,p_amount_pence,v_currency,v_card_country,p_fx_rate,p_fx_source,p_fx_reference_date
  ) returning id into v_payment_id;
  return v_payment_id;
end;
$$;

revoke all on function public.create_developer_reciprocity_unlock_payment(uuid,integer,text,text,numeric,text,date) from public, anon, authenticated;
grant execute on function public.create_developer_reciprocity_unlock_payment(uuid,integer,text,text,numeric,text,date) to service_role;

-- Keep the original three-argument GBP-only completion RPC in place for
-- any already-running app instances; the regional route uses this overload.
create function public.complete_developer_reciprocity_unlock_payment(
  p_unlock_id uuid,
  p_session_id text,
  p_payment_intent_id text,
  p_amount_pence integer,
  p_currency text
)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public, private
as $$
declare
  v_user_id uuid;
  v_status text;
  v_amount integer;
  v_currency text;
begin
  if auth.role() <> 'service_role' then raise exception 'Service role required'; end if;
  select user_id,status,amount_pence,currency
    into v_user_id,v_status,v_amount,v_currency
  from private.developer_reciprocity_unlock_payments
  where id=p_unlock_id
    and (stripe_checkout_session_id is null or stripe_checkout_session_id=p_session_id)
  for update;
  if v_user_id is null then return false; end if;
  if v_amount <> p_amount_pence or v_currency <> lower(trim(coalesce(p_currency,''))) then
    raise exception 'Stripe campaign unlock amount or currency does not match the stored Checkout quote';
  end if;
  if v_status='paid' then return true; end if;
  if v_status not in ('pending','checkout_created') then return false; end if;

  update private.developer_reciprocity_unlock_payments
  set status='paid',stripe_checkout_session_id=p_session_id,
      stripe_payment_intent_id=p_payment_intent_id,paid_at=coalesce(paid_at,now())
  where id=p_unlock_id;

  insert into private.developer_reciprocity_credits(user_id,source_type,source_id,created_at)
  values (v_user_id,'paid_unlock',p_unlock_id,now())
  on conflict (user_id,source_type,source_id) do nothing;

  if not exists (
    select 1 from public.notifications
    where recipient_id=v_user_id and dedupe_key='developer-reciprocity-unlock:'||p_unlock_id::text
  ) then
    insert into public.notifications(recipient_id,kind,title,message,href,entity_type,entity_id,dedupe_key)
    values (v_user_id,'developer_reciprocity_unlock','Campaign unlock ready',
      'Your one-time campaign unlock payment was received. You can now publish one campaign.',
      '/my-submissions','developer_reciprocity_unlock',p_unlock_id,
      'developer-reciprocity-unlock:'||p_unlock_id::text);
  end if;
  return true;
end;
$$;

revoke all on function public.complete_developer_reciprocity_unlock_payment(uuid,text,text,integer,text) from public, anon, authenticated;
grant execute on function public.complete_developer_reciprocity_unlock_payment(uuid,text,text,integer,text) to service_role;

commit;
