begin;

create table if not exists public.tester_stripe_reonboarding_emails (
  id uuid primary key default gen_random_uuid(),
  tester_id uuid not null references public.profiles(id) on delete restrict,
  recipient text not null check (length(recipient) between 3 and 254),
  status text not null default 'pending'
    check (status in ('pending','sending','sent','failed','unknown')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  attempted_at timestamptz,
  sent_at timestamptz,
  next_attempt_at timestamptz,
  provider_message_id text,
  last_error text,
  unique(tester_id)
);

create unique index if not exists tester_stripe_reonboarding_emails_recipient_uidx
  on public.tester_stripe_reonboarding_emails (lower(recipient));

create index if not exists tester_stripe_reonboarding_emails_queue_idx
  on public.tester_stripe_reonboarding_emails(status,next_attempt_at,created_at)
  where status='pending';

alter table public.tester_stripe_reonboarding_emails enable row level security;
revoke all on public.tester_stripe_reonboarding_emails from public, anon, authenticated;
grant select, insert, update on public.tester_stripe_reonboarding_emails to service_role;

commit;
