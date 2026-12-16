-- Brings conversations, reviews, wallets and profile_views in line with the backend code.
-- Both tables were empty on the live project when this was written, so the renames lose no data.

-- Conversations hold two participants, stored in id order. Roles (buyer and seller)
-- are worked out per conversation in lib/conversations.ts, so the columns are not buyer/seller.
alter table public.conversations rename column buyer_id to participant_one_id;
alter table public.conversations rename column seller_id to participant_two_id;
alter table public.conversations drop constraint if exists conversations_listing_id_buyer_id_key;
alter table public.conversations
  add constraint conversations_pair_order_check check (participant_one_id < participant_two_id);
alter table public.conversations
  add constraint conversations_listing_pair_key unique (listing_id, participant_one_id, participant_two_id);

-- Reviews: the code reads reviewee_id, comment and order_id.
alter table public.reviews rename column seller_id to reviewee_id;
alter table public.reviews rename column body to comment;
alter table public.reviews add column if not exists order_id uuid references public.orders (id) on delete set null;

-- Role rules. Conversations no longer require a buyer and a seller, because the code
-- allows any two users to talk (roles are worked out per conversation). Reviews still
-- need a buyer reviewer and a seller reviewee.
create or replace function app.enforce_roles()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  case tg_table_name
    when 'listings' then
      perform app.require_account(new.seller_id, 'seller', 'Only sellers can create listings');
    when 'auctions' then
      perform app.require_account(new.seller_id, 'seller', 'Only sellers can run auctions');
    when 'subscriptions' then
      perform app.require_account(new.user_id, 'seller', 'Pro is for sellers');
    when 'verifications' then
      perform app.require_account(new.user_id, 'seller', 'Only seller accounts can get verified');
    when 'bids' then
      perform app.require_account(new.bidder_id, 'buyer', 'Only buyers can bid');
    when 'unlocks' then
      perform app.require_account(new.buyer_id, 'buyer', 'Only buyers can unlock content');
      perform app.require_account(new.seller_id, 'seller', 'Seller not found');
    when 'custom_requests' then
      perform app.require_account(new.buyer_id, 'buyer', 'Only buyers can send custom requests');
      perform app.require_account(new.seller_id, 'seller', 'Seller not found');
    when 'reviews' then
      perform app.require_account(new.reviewer_id, 'buyer', 'Only buyers can leave reviews');
      perform app.require_account(new.reviewee_id, 'seller', 'Only sellers can be reviewed');
  end case;
  return new;
end;
$function$;

-- Typing indicator access, now on the renamed participant columns
create or replace function realtime_access.can_use_typing(topic text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
      from public.conversations c
      join public.users u on u.id in (c.participant_one_id, c.participant_two_id)
     where topic = 'typing:' || c.id::text
       and u.token_identifier = 'supabase|' || auth.uid()::text
       and u.read_receipts
       and not exists (
         select 1 from public.blocks b
          where (b.blocker_id = c.participant_one_id and b.blocked_id = c.participant_two_id)
             or (b.blocker_id = c.participant_two_id and b.blocked_id = c.participant_one_id)
       )
  );
$$;

-- Wallets: one row per user, created at sign-up and changed by lib/coins.ts
create table if not exists public.wallets (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  user_id uuid not null unique references public.users (id) on delete cascade,
  available_balance integer not null default 0 check (available_balance >= 0),
  pending_escrow_balance integer not null default 0 check (pending_escrow_balance >= 0),
  lifetime_earnings integer not null default 0 check (lifetime_earnings >= 0)
);
insert into public.wallets (user_id)
select id from public.users
on conflict (user_id) do nothing;
alter table public.wallets enable row level security;
revoke all on public.wallets from anon, authenticated;

-- Profile visits, written by activity.ts
create table if not exists public.profile_views (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default clock_timestamp(),
  profile_id uuid not null references public.users (id) on delete cascade,
  viewer_id uuid not null references public.users (id) on delete cascade
);
create index if not exists profile_views_profile_idx on public.profile_views (profile_id, created_at);
alter table public.profile_views enable row level security;
revoke all on public.profile_views from anon, authenticated;
