alter table public.reviews add column if not exists order_id uuid references public.orders (id) on delete set null;

create table public.verification_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('seller_badge', 'age')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  photo_storage_id text,
  birth_date date,
  id_storage_id text,
  selfie_storage_id text,
  reason text,
  requested_at timestamptz not null default now(),
  reviewed_at timestamptz,
  unique (user_id, kind)
);

create index verification_requests_pending_idx on public.verification_requests (status, requested_at);

alter table public.verification_requests enable row level security;
revoke all on public.verification_requests from anon, authenticated;
