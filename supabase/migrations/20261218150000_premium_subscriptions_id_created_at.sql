-- The generic row reader expects every table to have an id and created_at.
-- premium_subscriptions is keyed by user_id, so it needs an id for the admin
-- approve/decline calls and a created_at for document creation time.
alter table public.premium_subscriptions
  add column id uuid not null default gen_random_uuid() unique,
  add column created_at timestamptz not null default clock_timestamp();
