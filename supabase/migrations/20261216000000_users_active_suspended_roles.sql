-- The backend writes users.is_active, users.is_suspended and users.password_hash,
-- and sign-up writes the buyer/creator roles. None of those were in the migrations.
alter table public.users add column if not exists is_active boolean not null default true;
alter table public.users add column if not exists is_suspended boolean not null default false;
alter table public.users add column if not exists password_hash text;

alter table public.users drop constraint if exists users_role_check;
alter table public.users add constraint users_role_check
  check (role in ('buyer', 'creator', 'moderator', 'admin'));
