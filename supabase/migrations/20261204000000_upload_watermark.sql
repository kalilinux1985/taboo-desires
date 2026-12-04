-- Watermarking moved to upload time (see functions/scrub-media): every uploaded image is
-- stamped with its owner's username once, so the per-buyer copies and the sweep are gone.
select cron.unschedule(jobid) from cron.job where jobname = 'watermark-media-sweep';

alter table public.unlocks
  drop column if exists watermarked,
  drop column if exists watermark_copies;
