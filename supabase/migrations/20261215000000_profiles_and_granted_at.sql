-- Profiles keyed by user_id (the backend reads and writes them in lib/profiles.ts),
-- plus the unlock grant time used by the monthly sales counts (modules/users.ts).
create extension if not exists citext;
create extension if not exists pg_net;

do $$
begin
  if not exists (select 1 from pg_type where typname = 'dm_privacy_rule') then
    create type public.dm_privacy_rule as enum ('open', 'premium_buyers_only', 'pay_per_message');
  end if;
end
$$;

create table if not exists public.profiles (
  user_id uuid primary key references public.users (id) on delete cascade,
  handle citext not null unique check (char_length(handle) between 1 and 60),
  display_name text not null default '' check (char_length(display_name) <= 120),
  bio text check (char_length(bio) <= 2000),
  avatar_url text,
  banner_url text,
  dm_privacy_rule public.dm_privacy_rule not null default 'open',
  ppm_fee_tokens int not null default 0 check (ppm_fee_tokens >= 0),
  reply_score numeric(5, 2) not null default 100.00 check (reply_score >= 0 and reply_score <= 100),
  response_time_minutes int check (response_time_minutes >= 0),
  verified_age_confirmed boolean not null default false,
  total_sales_count int not null default 0 check (total_sales_count >= 0),
  total_sales_volume_tokens bigint not null default 0 check (total_sales_volume_tokens >= 0),
  shop_name text,
  location text,
  account_type text,
  verified boolean not null default false,
  avatar_storage_id text,
  seller_details jsonb,
  buyer_details jsonb,
  settings jsonb,
  notifications_seen_at timestamptz,
  push_checked_at timestamptz,
  read_receipts boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_profiles_ranking on public.profiles (reply_score desc, total_sales_volume_tokens desc);

alter table public.profiles enable row level security;
revoke all on table public.profiles from anon, authenticated;

alter table public.unlocks add column if not exists granted_at timestamptz;
