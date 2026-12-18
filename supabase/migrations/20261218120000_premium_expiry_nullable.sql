-- A pending Pro request has no expiry yet, so expires_at must be allowed to be NULL.
alter table public.premium_subscriptions alter column expires_at drop not null;
