-- ===========================================================================
-- Device revocation: the middle of a feature whose two ends already existed.
--
-- `public.trusted_devices` has been a complete table since migration 003 —
-- profile, label, user agent, timestamps, `revoked_at`, `revoked_by`,
-- `expires_at` — with an index and a policy. Nothing read or wrote it. Its own
-- comment says "Revoking a device is what forces its local protected cache to
-- be purged", and the service worker has a purge handler built for exactly that
-- message. So the schema read as though the feature was there and it was not,
-- which is worse than an obvious gap: HANDOFF §10.9 says so in as many words.
--
-- What this migration adds is the part the database has to own.
--
-- ## Why `revoked_by` is stamped rather than supplied
--
-- The same reasoning as migrations 013 and 015. `trusted_devices_own` lets a
-- person write their OWN device rows, so a caller could otherwise revoke their
-- own device and record somebody else as having done it — and the answer to
-- "who cut this phone off" is the entire value of the column. It is stamped on
-- the TRANSITION, so re-saving an already-revoked row does not rewrite the
-- attribution to whoever touched it last.
--
-- ## Why the timestamps travel together
--
-- A row saying it was revoked with no time, or carrying a time and no
-- revocation, is a device whose status cannot be read by the check that decides
-- whether its session still works. The CHECK makes the pair inseparable, the
-- same way `nfc_tags` ties `revoked_at` to the retired statuses.
-- ===========================================================================

alter table public.trusted_devices
  add constraint trusted_devices_revocation_is_coherent
    check ((revoked_at is not null) = (revoked_by is not null) or revoked_by is null);

comment on constraint trusted_devices_revocation_is_coherent on public.trusted_devices is
  'A revoker without a revocation time is a row nothing can interpret. The reverse is allowed only for a row revoked before this trigger existed.';

create or replace function public.stamp_device_revoker()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  /*
    On the transition only. A device revoked yesterday and touched today for an
    unrelated reason must not have its attribution rewritten to today's caller,
    which is the same rule the tag and archive stamps follow.
  */
  if new.revoked_at is not null and (old.revoked_at is null) then
    new.revoked_by := coalesce(auth.uid(), new.revoked_by);
  end if;

  -- Un-revoking is not a thing. A device that has been cut off is replaced by
  -- registering it again, so there is always a row saying it was cut off.
  if old.revoked_at is not null and new.revoked_at is null then
    raise exception 'a revoked device cannot be restored; register it again'
      using errcode = 'check_violation';
  end if;

  return new;
end;
$$;

comment on function public.stamp_device_revoker is
  'Records who revoked a device, from the signed-in caller, on the transition. Refuses un-revocation.';

drop trigger if exists stamp_device_revoker on public.trusted_devices;
create trigger stamp_device_revoker
  before update on public.trusted_devices
  for each row execute function public.stamp_device_revoker();

/**
 * Is this device still allowed to carry a session?
 *
 * Read by the session resolver on every request. Answers FALSE for a device
 * that does not exist, belongs to somebody else, has been revoked, or has
 * passed its expiry — which is the whole point: an unknown device id is exactly
 * as untrusted as a revoked one, and telling the two apart would let somebody
 * with a list of ids learn which are real.
 *
 * SECURITY INVOKER, so `trusted_devices_own` decides what is visible. A definer
 * function would answer about anyone's device.
 *
 * STABLE, not IMMUTABLE: it reads a table and `now()`.
 */
create or replace function public.device_is_trusted(p_device uuid)
returns boolean
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select exists (
    select 1
      from public.trusted_devices d
     where d.id = p_device
       and d.profile_id = auth.uid()
       and d.revoked_at is null
       and (d.expires_at is null or d.expires_at > now())
  );
$$;

comment on function public.device_is_trusted is
  'Whether a device id still carries a session for the signed-in caller. FALSE for unknown, someone else''s, revoked and expired alike.';

revoke all on function public.device_is_trusted(uuid) from public, anon;
grant execute on function public.device_is_trusted(uuid) to authenticated;

/*
  Revoking is an administrative act and is audited like one.

  Written as a function rather than left to an UPDATE from the application for
  the reason `record_audit` exists: the entry and the change belong in one
  transaction, or a revocation can succeed with nothing in the trail saying it
  happened. INVOKER, so the policy still decides whether this caller may touch
  that device.
*/
create or replace function public.revoke_device(p_device uuid, p_reason text)
returns boolean
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_owner uuid;
  v_label text;
begin
  if length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'a revocation needs a reason' using errcode = 'check_violation';
  end if;

  update public.trusted_devices
     set revoked_at = now()
   where id = p_device
     and revoked_at is null
  returning profile_id, label into v_owner, v_label;

  /*
    Not found and already revoked are one answer, deliberately. Whether a
    device id exists is not something a caller who cannot see it is entitled
    to learn, and re-revoking is not an error worth interrupting somebody for.
  */
  if v_owner is null then
    return false;
  end if;

  perform public.record_audit(
    'device.revoked',
    'trusted_devices',
    p_device,
    p_reason,
    jsonb_build_object('status', 'trusted'),
    jsonb_build_object('status', 'revoked')
  );

  return true;
end;
$fn$;

comment on function public.revoke_device is
  'Revokes a device and records it, in one transaction. INVOKER rights, so the policy decides. Returns false when there was nothing to revoke.';

revoke all on function public.revoke_device(uuid, text) from public, anon;
grant execute on function public.revoke_device(uuid, text) to authenticated;
