-- Pin the search_path on the username helpers so they can't be redirected by a
-- user-owned schema, and move citext out of public (applied to live 2026-12-18).
alter function app.make_username(text, uuid) set search_path = '';
alter function app.set_username() set search_path = '';

alter extension citext set schema extensions;
