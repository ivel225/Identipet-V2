-- ===========================================================================
-- When access is taken away, end the sessions that carried it.
--
-- Three actions said they cut a person off and did not:
--
--   * Revoking a device set `trusted_devices.revoked_at`, which only the
--     website's cookie check consulted. The browser's Supabase session lived
--     on: drop the device cookie, send the token as a bearer, or refresh it,
--     and it kept every permission it had.
--   * An administrator's password reset told them the person "has been
--     signed out everywhere", and signed nobody out.
--   * Deactivating an account refused new requests, but left its refresh
--     tokens able to mint new access tokens indefinitely.
--
-- Supabase keeps each sign-in as a row in `auth.sessions`; deleting it ends
-- that sign-in. Its refresh token stops working at once, and the website's
-- own check (`getUser`) refuses it on the next request. An access token
-- already issued can still be presented directly to the database until it
-- expires (an hour at most), because the database checks only its signature.
--
-- A device is linked to EVERY sign-in made on it — the website records the
-- device again at each sign-in — taken from the signed-in token itself, never
-- from anything the client sends. Links are only ever added, so nothing a
-- device holder does can shrink what revoking that device ends. Devices
-- registered before this migration have no links until their next sign-in.
--
-- Also here: scans called directly against the database were not rate
-- limited at all — the scan budget is charged by the website's route, and the
-- database function never asked. A looser backstop budget is now charged
-- inside the scan function itself (last section).
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Ending sessions
-- ---------------------------------------------------------------------------

/*
  Ends sessions in Supabase Auth. Runs with the function owner's rights, which
  is what may write `auth.sessions`; nobody can call it directly. A failure to
  end a session must not undo the revocation or deactivation that asked for
  it, so it is caught, reported, and answered with -1.
*/
create or replace function public.end_auth_sessions(p_user uuid, p_sessions uuid[])
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_ended integer := 0;
begin
  begin
    if p_sessions is not null then
      delete from auth.sessions where id = any (p_sessions);
    elsif p_user is not null then
      delete from auth.sessions where user_id = p_user;
    end if;
    get diagnostics v_ended = row_count;
  exception when others then
    raise warning 'sessions could not be ended: %', sqlerrm;
    return -1;
  end;
  return v_ended;
end;
$fn$;

revoke all on function public.end_auth_sessions(uuid, uuid[]) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Devices remember every sign-in made on them
-- ---------------------------------------------------------------------------

create table if not exists public.trusted_device_sessions (
  device_id  uuid not null references public.trusted_devices (id) on delete cascade,
  session_id uuid not null,
  linked_at  timestamptz not null default now(),
  primary key (device_id, session_id)
);

comment on table public.trusted_device_sessions is
  'Every Supabase Auth sign-in made on a trusted device. All of them end when the device is revoked.';

-- Written only by the trigger below; no client reads or writes it.
alter table public.trusted_device_sessions enable row level security;
alter table public.trusted_device_sessions force row level security;
revoke all on public.trusted_device_sessions from public, anon, authenticated;

/*
  Devices are revoked, never deleted — nothing in the application deletes
  one. Deleting a device row would also delete its sign-in links, so a holder
  could remove their own device just before an administrator revoked it and
  keep every sign-in alive. Clients may no longer delete device rows.
*/
revoke delete on public.trusted_devices from authenticated;

create or replace function public.tg_trusted_devices_link_session()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_session uuid;
begin
  /*
    Only the device's own holder, signed in, links a session — and only the
    session of the token they are signed in with. An administrator revoking
    the device links nothing.
  */
  if new.profile_id = auth.uid() and new.revoked_at is null then
    v_session := nullif(
      coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb ->> 'session_id',
      ''
    )::uuid;
    if v_session is not null then
      insert into public.trusted_device_sessions (device_id, session_id)
      values (new.id, v_session)
      on conflict do nothing;
    end if;
  end if;
  return new;
end;
$fn$;

revoke all on function public.tg_trusted_devices_link_session() from public, anon, authenticated;

drop trigger if exists trusted_devices_link_session on public.trusted_devices;
create trigger trusted_devices_link_session
  after insert or update on public.trusted_devices
  for each row execute function public.tg_trusted_devices_link_session();

-- A revoked device's sign-ins end with it.
create or replace function public.tg_trusted_devices_end_sessions()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_sessions uuid[];
begin
  if old.revoked_at is null and new.revoked_at is not null then
    select array_agg(s.session_id) into v_sessions
      from public.trusted_device_sessions s
     where s.device_id = new.id;
    if v_sessions is not null then
      perform public.end_auth_sessions(null, v_sessions);
    end if;
  end if;
  return new;
end;
$fn$;

revoke all on function public.tg_trusted_devices_end_sessions() from public, anon, authenticated;

drop trigger if exists trusted_devices_end_sessions on public.trusted_devices;
create trigger trusted_devices_end_sessions
  after update of revoked_at on public.trusted_devices
  for each row execute function public.tg_trusted_devices_end_sessions();

-- ---------------------------------------------------------------------------
-- A deactivated account's sign-ins end with it, everywhere
-- ---------------------------------------------------------------------------

create or replace function public.tg_profiles_end_sessions_on_deactivation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if old.active and not new.active then
    perform public.end_auth_sessions(new.id, null);
  end if;
  return new;
end;
$fn$;

revoke all on function public.tg_profiles_end_sessions_on_deactivation() from public, anon, authenticated;

drop trigger if exists profiles_end_sessions_on_deactivation on public.profiles;
create trigger profiles_end_sessions_on_deactivation
  after update of active on public.profiles
  for each row execute function public.tg_profiles_end_sessions_on_deactivation();

-- ---------------------------------------------------------------------------
-- An administrator's password reset ends every sign-in of that person
-- ---------------------------------------------------------------------------

/*
  Only a user administrator may, and the database checks it here rather than
  trusting the app's own check, because the reset itself runs with the
  service role. Returns how many sign-ins ended, or -1 if they could not be,
  and the audit entry says which.
*/
create or replace function public.end_user_sessions(p_profile uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_ended integer;
begin
  if not public.has_capability('manage_users') then
    raise exception 'Only a user administrator can sign someone out.' using errcode = '42501';
  end if;

  v_ended := public.end_auth_sessions(p_profile, null);

  if v_ended >= 0 then
    perform public.record_audit(
      'user.signed_out_everywhere',
      'profiles',
      p_profile,
      'Every sign-in of this account was ended after its password was reset.'
    );
  else
    perform public.record_audit(
      'user.sign_out_failed',
      'profiles',
      p_profile,
      'The password was reset, but this account''s existing sign-ins could not be ended.'
    );
  end if;

  return v_ended;
end;
$fn$;

comment on function public.end_user_sessions is
  'Ends every Supabase Auth session of one account. User administrators only. Returns -1 if they could not be ended.';

revoke all on function public.end_user_sessions(uuid) from public, anon;
grant execute on function public.end_user_sessions(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- A scan budget the database enforces itself
-- ---------------------------------------------------------------------------
--
-- `scan_backstop` is charged only here, never by the application, so it has
-- no TypeScript mirror. It is twice the website's own scan budget: a person
-- using the site always meets the site's limit first, and a script calling
-- the database directly meets this one.

create or replace function public.rate_limit_budget(p_bucket text)
returns table (max_hits integer, window_ms bigint)
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select b.max_hits, b.window_ms
    from (values
      ('scan',          60,  60000::bigint),
      ('sync',          300, 60000::bigint),
      ('signin',        10,  300000::bigint),
      ('tag_issue',     30,  60000::bigint),
      ('pet_search',    60,  60000::bigint),
      -- Database-only backstop for direct scans; see above.
      ('scan_backstop', 120, 60000::bigint)
    ) as b(bucket, max_hits, window_ms)
   where b.bucket = p_bucket;
$fn$;

create or replace function public.resolve_scan_token(p_token text)
returns table (result public.scan_result, pet_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_budget record;
begin
  /*
    Charged first, before anything is looked up or recorded — malformed
    tokens included — so a refused scan reveals nothing and writes at most one
    row per window: a flood must not fill the scan log, which is most of what
    the limit protects.
  */
  if auth.uid() is not null then
    select * into v_budget from public.rate_limit_consume('scan_backstop', 1, true);
    if not v_budget.allowed then
      if v_budget.is_first_refusal and public.is_active_staff() then
        insert into public.scan_events (pet_id, actor_id, result, source)
        values (null, auth.uid(), 'rate_limited', 'online');
      end if;
      return query select 'rate_limited'::public.scan_result, null::uuid;
      return;
    end if;
  end if;

  /*
    Hashed exactly as `hashTagToken` does in the app: SHA-256 of the UTF-8
    bytes, lower-case hex. Anything too long to be a tag token resolves as an
    unknown tag rather than being hashed.
  */
  if p_token is null or length(p_token) > 512 then
    return query select * from public.resolve_scan('');
    return;
  end if;

  return query
    select * from public.resolve_scan(encode(sha256(convert_to(p_token, 'UTF8')), 'hex'));
end;
$fn$;
