-- Listings can be priced in local currency. price_cents stays the USD amount (coins, offers,
-- auctions and contracts all read it); price_local_cents and price_currency keep what the
-- seller typed, and fx_rate_micros locks the rate used at save time.
create table if not exists public.fx_rates (
  currency text primary key check (currency in ('USD', 'GBP', 'EUR', 'CAD', 'AUD')),
  usd_per_unit_micros int not null check (usd_per_unit_micros > 0),
  fetched_at timestamptz not null default now()
);
alter table public.fx_rates enable row level security;
revoke all on table public.fx_rates from anon, authenticated;
insert into public.fx_rates (currency, usd_per_unit_micros) values ('USD', 1000000) on conflict (currency) do nothing;

alter table public.listings
  add column if not exists price_currency text not null default 'USD'
    check (price_currency in ('USD', 'GBP', 'EUR', 'CAD', 'AUD')),
  add column if not exists price_local_cents int,
  add column if not exists fx_rate_micros int;

update public.listings
   set price_local_cents = price_cents, fx_rate_micros = 1000000
 where price_local_cents is null;

-- Daily refresh of the exchange rates (see functions/fx-rates). Runs at 06:15 UTC.
select cron.unschedule('fx-rates-daily') where exists (select 1 from cron.job where jobname = 'fx-rates-daily');
select cron.schedule(
  'fx-rates-daily',
  '15 6 * * *',
  $$select net.http_post(
      url := 'https://xaczugadcbhjfnjzcdoe.supabase.co/functions/v1/fx-rates',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhhY3p1Z2FkY2JoamZuanpjZG9lIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM2Mzc5NjgsImV4cCI6MjEwOTIxMzk2OH0.J4xYgtRcWtN8aSEy2SiaIBvdOwlruacz-it3PYFNBkg'),
      body := '{}'::jsonb
    )$$
);
