-- Instant Content unlocks charge a service fee on top of the content price (see modules/coins.ts).
alter table public.coin_ledger drop constraint if exists coin_ledger_kind_check;
alter table public.coin_ledger
  add constraint coin_ledger_kind_check check (kind in (
    'pack', 'grant', 'purchase', 'sale', 'unlock', 'unlock_sale', 'refund', 'refund_sale', 'tip', 'tip_received', 'service_fee'
  ));
