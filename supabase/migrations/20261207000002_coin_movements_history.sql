create table public.coin_movements (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id),
  delta integer not null check (delta <> 0),
  balance_after integer not null,
  kind text not null,
  listing_id uuid,
  order_id uuid,
  actor_id uuid,
  note text,
  created_at timestamptz not null default now()
);

create index coin_movements_user_idx on public.coin_movements (user_id, created_at desc);

alter table public.coin_movements enable row level security;
revoke all on public.coin_movements from anon, authenticated;
