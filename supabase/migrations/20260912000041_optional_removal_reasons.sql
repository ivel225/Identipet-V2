-- ===========================================================================
-- Removing something no longer demands a reason.
-- ===========================================================================
--
-- Archiving an owner, archiving a pet, retiring a tag and revoking a device
-- each required a written reason, in the form AND here. The requirement is now
-- the pilot owner's to apply as office practice rather than the database's to
-- enforce: a clerk who has been told to write "lost" to get past a form writes
-- "lost", and a trail full of that is worse than a trail that says plainly
-- that nobody gave a reason.
--
-- What does NOT change, and is the point of keeping these constraints at all:
--
--   * A reason may still only exist where the thing it explains exists. A row
--     carrying an archive reason but no archive date is a record that half
--     wrote itself, and that is still refused.
--   * Every removal is still audited — who, what, when — by the same
--     functions as before. `audit_events.reason` has always been nullable, so
--     an entry with no reason is a first-class entry rather than a broken one.
--   * Corrections are untouched. `vaccination_correction_has_reason` still
--     stands: correcting a clinical record replaces it, and the reason is the
--     only thing that says why the original was wrong.
--   * Deactivating a staff account, changing a role, granting a permission
--     exception and resetting a password all still require one. Those act on
--     a person rather than on a record, and `capability_grants.reason` keeps
--     its NOT NULL.

alter table public.owners drop constraint owners_archive_coherent;
alter table public.owners add constraint owners_archive_coherent
  check (archived_at is not null or archive_reason is null);

alter table public.pets drop constraint pets_archive_coherent;
alter table public.pets add constraint pets_archive_coherent
  check (archived_at is not null or archive_reason is null);

alter table public.nfc_tags drop constraint nfc_tags_revocation_has_reason;
alter table public.nfc_tags add constraint nfc_tags_revocation_has_reason
  check (revoked_at is not null or revoked_reason is null);

/*
  Revoking a device, without the reason guard.

  Everything else is as migration 019 left it — INVOKER rights so the policy
  still decides, the audit entry in the same transaction as the revocation, and
  one answer for "no such device" and "already revoked" alike.

  A blank reason is stored as NULL rather than as an empty string, so the trail
  distinguishes "nobody said" from "somebody typed a space". Callers that pass
  a reason are unaffected.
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
    nullif(btrim(coalesce(p_reason, '')), ''),
    jsonb_build_object('status', 'trusted'),
    jsonb_build_object('status', 'revoked')
  );

  return true;
end;
$fn$;

comment on function public.revoke_device is
  'Revokes a device and records it, in one transaction. INVOKER rights, so the policy decides. A reason is optional and stored on the audit entry. Returns false when there was nothing to revoke.';

revoke all on function public.revoke_device(uuid, text) from public, anon;
grant execute on function public.revoke_device(uuid, text) to authenticated;
