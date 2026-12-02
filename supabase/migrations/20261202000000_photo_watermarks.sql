-- Watermarked photos for Instant Content (see functions/watermark-media).
-- When a seller has "Watermark photos I sell" on, a granted unlock is flagged
-- at grant time. watermark_copies then maps each locked photo's original
-- storage id to its stamped copy, which only the buyer's signed URL ever shows.
-- Videos are not stamped yet, so they never appear here.
alter table public.unlocks
  add column if not exists watermarked boolean not null default false,
  add column if not exists watermark_copies jsonb not null default '{}'::jsonb;

-- Every minute, stamp any granted photo that still has no copy (safe to repeat).
-- The browser also calls the function right after an unlock, so most copies are ready at once.
select cron.schedule(
  'watermark-media-sweep',
  '* * * * *',
  $$select net.http_post(
      url := 'https://xaczugadcbhjfnjzcdoe.supabase.co/functions/v1/watermark-media',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InhhY3p1Z2FkY2JoamZuanpjZG9lIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTM2Mzc5NjgsImV4cCI6MjEwOTIxMzk2OH0.J4xYgtRcWtN8aSEy2SiaIBvdOwlruacz-it3PYFNBkg'
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    )$$
);
