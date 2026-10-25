-- ===========================================================================
-- Close three ways a signed-in account could go around the rules by calling
-- the database directly instead of through the app.
--
-- 1. A staff member could rewrite their own `role` or `active` flag.
--    `profiles_self_update_display_name` limited WHICH ROW a person could
--    update, not which columns, and `authenticated` still holds table-wide
--    UPDATE on profiles. So any account could make itself an administrator,
--    and a deactivated account could switch itself back on — with no audit
--    entry either way. No screen edits a person's own profile, so the policy
--    goes, and a trigger refuses any change to the privileged columns by
--    anyone who is not a user administrator, whatever policy lets the row
--    through in future.
--
-- 2. A tag's stored digest worked as the tag. `resolve_scan` took the SHA-256
--    of the token as proof that a collar had been scanned, and every active
--    staff member can read `nfc_tags.token_hash`. Reading the table and
--    replaying a digest gave field personnel a `known` scan — and with it the
--    household's exact location — without touching a tag. The scan now takes
--    the token itself and hashes it here; the digest-taking function is no
--    longer callable by accounts. A digest read from the table proves nothing.
--
-- 3. `write_household_location` trusted a caller-supplied
--    `p_already_entitled`. Any account — including a deactivated one, since
--    the function never asked — could pass `true` and overwrite any
--    household's point. Entitlement is now decided here: the caller must be
--    active staff, and either be entitled to the household's location or be
--    the person who registered the household, giving it its first point (the
--    offline "register a household and its location together" case).
--
--    That makes `owners.created_by` load-bearing, and until now an editor
--    could rewrite it with a plain UPDATE, as they could the location columns
--    themselves. Both are now fixed for direct callers: the author columns
--    keep their original values, and the location columns change only inside
--    the database's own location functions.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. profiles: role and active belong to user administrators
-- ---------------------------------------------------------------------------

drop policy if exists profiles_self_update_display_name on public.profiles;

create or replace function public.tg_profiles_guard_privileged()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  /*
    Only a signed-in caller is checked. Migrations and the service role act
    with no `auth.uid()`, and they are already trusted with the whole table.
    `has_capability` reads the caller's row as it was before this update, so
    an administrator demoting themselves is judged as the administrator they
    still are.
  */
  if auth.uid() is not null
     and (new.role, new.active, new.deactivated_at, new.deactivated_by)
         is distinct from (old.role, old.active, old.deactivated_at, old.deactivated_by)
     and not public.has_capability('manage_users') then
    raise exception 'Only a user administrator can change a role or deactivate an account.'
      using errcode = '42501';
  end if;
  return new;
end;
$fn$;

revoke all on function public.tg_profiles_guard_privileged() from public, anon, authenticated;

drop trigger if exists profiles_guard_privileged on public.profiles;
create trigger profiles_guard_privileged
  before update on public.profiles
  for each row execute function public.tg_profiles_guard_privileged();

-- ---------------------------------------------------------------------------
-- 2. Scans take the token, not its digest
-- ---------------------------------------------------------------------------

create or replace function public.resolve_scan_token(p_token text)
returns table (result public.scan_result, pet_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
begin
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

comment on function public.resolve_scan_token is
  'Resolves a scanned tag token and records the scan. The only scan entry point open to accounts: a stored digest is not a token.';

revoke all on function public.resolve_scan_token(text) from public, anon;
grant execute on function public.resolve_scan_token(text) to authenticated;

revoke execute on function public.resolve_scan(text) from authenticated;

-- ---------------------------------------------------------------------------
-- 3. Household location: entitlement decided here, never by the caller
-- ---------------------------------------------------------------------------

create or replace function public.tg_owners_guard_location()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  /*
    `current_user` is `authenticated` only for a caller's own statement. The
    location functions are SECURITY DEFINER, so their updates run as the
    function owner and pass; so do migrations and the service role.
  */
  if current_user = 'authenticated' then
    new.created_by := old.created_by;
    new.created_at := old.created_at;

    if (new.household_location, new.location_accuracy_m, new.location_source,
        new.location_consent_at, new.location_verified_at)
       is distinct from
       (old.household_location, old.location_accuracy_m, old.location_source,
        old.location_consent_at, old.location_verified_at) then
      raise exception 'A household''s location is changed only through its location functions.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$fn$;

revoke all on function public.tg_owners_guard_location() from public, anon, authenticated;

drop trigger if exists owners_guard_location on public.owners;
create trigger owners_guard_location
  before update on public.owners
  for each row execute function public.tg_owners_guard_location();

create or replace function public.write_household_location(
  p_owner_id uuid,
  p_longitude double precision,
  p_latitude double precision,
  p_accuracy_m numeric,
  p_source public.location_source,
  p_consent_at timestamptz,
  p_already_entitled boolean default false,
  p_reason text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_had_location boolean;
  v_created_by   uuid;
  v_entitled     boolean;
begin
  /*
    Lock the household first and decide on what the lock shows. Deciding
    before the lock would let two concurrent "first point" requests both see
    no point on file, and the second would then overwrite the first.
  */
  select household_location is not null, created_by
    into v_had_location, v_created_by
    from public.owners
   where id = p_owner_id
     and archived_at is null
   for update;

  if not found then
    raise exception 'That household could not be updated.' using errcode = 'no_data_found';
  end if;

  /*
    `p_already_entitled` is now only a request to use the "I registered this
    household" route. It is honoured only for the household's recorded
    creator, and only for its FIRST point: a household registered offline
    whose location arrives in a later sync (an interrupted batch) still gets
    it, but the route can never overwrite a point that is already on file.
    `created_by` cannot be rewritten by a caller (see owners_guard_location
    below).
  */
  v_entitled := public.is_active_staff() and (
    public.can_view_exact_location(p_owner_id)
    or (p_already_entitled and v_created_by = auth.uid() and not v_had_location)
  );

  if not v_entitled then
    perform public.record_audit(
      'location.write_refused',
      'owners',
      p_owner_id,
      'Caller is not entitled to write this household''s exact location.'
    );
    raise exception 'That household could not be updated.' using errcode = 'no_data_found';
  end if;

  update public.owners
     set household_location = public.make_household_point(p_longitude, p_latitude),
         location_accuracy_m = p_accuracy_m,
         location_source = p_source,
         location_consent_at = p_consent_at,
         location_verified_at = null
   where id = p_owner_id;

  perform public.record_audit(
    case when v_had_location then 'location.updated' else 'location.captured' end,
    'owners',
    p_owner_id,
    p_reason,
    jsonb_build_object('householdLocation', case when v_had_location then 'recorded' else null end),
    jsonb_build_object(
      'householdLocation', 'recorded',
      'locationSource', p_source::text,
      'accuracyM', 'recorded'
    )
  );
end;
$fn$;
