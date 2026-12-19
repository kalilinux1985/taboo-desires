-- account_type lives on public.profiles. The role check read public.users.account_type,
-- which is no longer maintained, so sellers were refused when creating listings.
create or replace function app.require_account(p_user_id uuid, p_wanted text, p_what text)
returns void
language plpgsql
set search_path = ''
as $$
declare
  u record;
begin
  if p_user_id is null or current_setting('app.skip_role_checks', true) = 'on' then
    return;
  end if;
  -- account_type lives on profiles; public.users.account_type is no longer maintained
  select p.account_type as account_type, us.role as role into u
    from public.users us
    left join public.profiles p on p.user_id = us.id
   where us.id = p_user_id;
  if not found or u.role = 'admin' or u.account_type = p_wanted then
    return;
  end if;
  raise exception '%', p_what using errcode = 'insufficient_privilege';
end;
$$;
