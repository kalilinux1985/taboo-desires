-- Paid DMs and tipping (see modules/messages.ts and lib/coins.ts).
-- Coin tips get their own ledger kinds, and a message can carry the coins tipped with it.
alter table public.coin_ledger drop constraint if exists coin_ledger_kind_check;
alter table public.coin_ledger
  add constraint coin_ledger_kind_check check (kind in (
    'pack', 'grant', 'purchase', 'sale', 'unlock', 'unlock_sale', 'refund', 'refund_sale', 'tip', 'tip_received'
  ));

alter table public.messages
  add column if not exists tip_coins int check (tip_coins > 0);
