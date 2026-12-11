create table public.premium_subscriptions (
  user_id uuid primary key references public.users(id) on delete cascade,
  plan text not null default 'pro' check (plan = 'pro'),
  status text not null check (status in ('pending', 'active', 'declined', 'cancelled')),
  requested_at timestamptz not null default now(),
  expires_at text not null default '',
  note text,
  requested_months integer,
  pay_another_way boolean not null default false
);

alter table public.premium_subscriptions enable row level security;
revoke all on public.premium_subscriptions from anon, authenticated;
