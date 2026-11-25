-- Revocation ends Auth immediately. A separate opaque token allows the
-- affected browser to learn that its cached pages should be purged.
create table public.browser_device_notices (
  device_id uuid primary key references public.trusted_devices(id) on delete cascade,
  token uuid not null unique default extensions.gen_random_uuid()
);
alter table public.browser_device_notices enable row level security;
create policy browser_device_notices_deny on public.browser_device_notices
  for all to authenticated using (false) with check (false);
revoke all on table public.browser_device_notices from public, anon, authenticated;

create function public.issue_browser_device_notice(p_device uuid)
returns uuid
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_token uuid;
begin
  if not public.is_active_staff()
    or not exists (
      select 1 from public.trusted_devices
       where id = p_device and profile_id = auth.uid() and revoked_at is null
    )
  then
    return null;
  end if;

  insert into public.browser_device_notices (device_id) values (p_device)
    on conflict (device_id) do nothing;
  select token into v_token from public.browser_device_notices where device_id = p_device;
  return v_token;
end;
$fn$;
revoke all on function public.issue_browser_device_notice(uuid) from public, anon;
grant execute on function public.issue_browser_device_notice(uuid) to authenticated;

create function public.browser_device_was_revoked(p_notice uuid)
returns boolean
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select exists (
    select 1 from public.browser_device_notices n
      join public.trusted_devices d on d.id = n.device_id
     where n.token = p_notice and d.revoked_at is not null
  );
$fn$;
revoke all on function public.browser_device_was_revoked(uuid) from public, anon;
-- Use an unguessable token, not the device identifier displayed to administrators.
grant execute on function public.browser_device_was_revoked(uuid) to anon, authenticated;
