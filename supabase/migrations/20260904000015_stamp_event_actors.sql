-- ===========================================================================
-- The rest of the half-populated actor columns.
--
-- Migration 014 dealt with `created_by` / `updated_by`. The same sweep found
-- the same shape everywhere the application writes a timestamp and leaves the
-- actor beside it empty:
--
--   * `nfc_tags.issued_by` — set when a tag is issued by `replace_nfc_tag`,
--     null when issued the ordinary way, because that path is a PostgREST
--     insert whose column list does not include it.
--   * `nfc_tags.verified_by` — never set by anything. The row records
--     `verified_at` and cannot say who confirmed it.
--   * `nfc_tags.revoked_by` — set by `replace_nfc_tag` and by the deactivation
--     function, null otherwise.
--   * `owners.archived_by`, `pets.archived_by` — never set. Archiving writes
--     `archived_at` and `archive_reason`, so the record answers when and why
--     and not who.
--
-- None of this loses information: `audit_events` has the actor for every one
-- of these actions and is the authoritative trail. These columns are
-- convenience provenance on the row itself — and a convenience that is correct
-- for some rows and empty for others is worse than one that is absent, because
-- a query over it looks complete.
--
-- Same rule as 014: `coalesce`, so an authenticated caller cannot attribute an
-- action to somebody else, and a migration or the seed running with no caller
-- keeps whatever it set deliberately.
--
-- ## Two left alone, deliberately
--
--   * `profiles.deactivated_by`. Deactivation is administrator-only and
--     already audited, and stamping it would mean a trigger on the table every
--     policy consults — a cost on every request to fill a column nothing reads.
--   * `owners.location_verified_by`. It pairs with `location_verified_at`,
--     which no feature sets: nothing in either application verifies a captured
--     household point yet. Filling the actor for an event that never happens
--     would be inventing provenance.
-- ===========================================================================

create or replace function public.stamp_tag_actors()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.issued_by := coalesce(auth.uid(), new.issued_by);
    return new;
  end if;

  /*
    Stamped on the TRANSITION, not whenever the column happens to be set.
    Re-saving a verified tag for an unrelated reason must not rewrite who
    verified it to whoever touched it last.
  */
  if new.verified_at is not null and old.verified_at is null then
    new.verified_by := coalesce(auth.uid(), new.verified_by);
  end if;

  if new.revoked_at is not null and old.revoked_at is null then
    new.revoked_by := coalesce(auth.uid(), new.revoked_by);
  end if;

  return new;
end;
$$;

comment on function public.stamp_tag_actors is
  'Records who issued, verified and revoked a tag, from the signed-in caller, on the transition rather than on every write.';

drop trigger if exists stamp_tag_actors on public.nfc_tags;
create trigger stamp_tag_actors
  before insert or update on public.nfc_tags
  for each row execute function public.stamp_tag_actors();

create or replace function public.stamp_archive_actor()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if new.archived_at is not null and (tg_op = 'INSERT' or old.archived_at is null) then
    new.archived_by := coalesce(auth.uid(), new.archived_by);
  elsif new.archived_at is null then
    /*
      Restoring clears it, for the same reason `archive_reason` is cleared: a
      live record carrying "archived by Ana" is a record that reads as archived
      to anything looking at that column instead of at `archived_at`.
    */
    new.archived_by := null;
  end if;

  return new;
end;
$$;

comment on function public.stamp_archive_actor is
  'Records who archived a record, and clears it again when the record is restored.';

drop trigger if exists stamp_archive_actor on public.owners;
create trigger stamp_archive_actor
  before insert or update on public.owners
  for each row execute function public.stamp_archive_actor();

drop trigger if exists stamp_archive_actor on public.pets;
create trigger stamp_archive_actor
  before insert or update on public.pets
  for each row execute function public.stamp_archive_actor();
