alter table public.verification_requests drop constraint verification_requests_status_check;
alter table public.verification_requests add constraint verification_requests_status_check check (status in ('pending', 'approved', 'rejected', 'underage'));
