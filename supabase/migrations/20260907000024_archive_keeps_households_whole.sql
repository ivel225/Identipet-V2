-- ---------------------------------------------------------------------------
-- An archived household must not hold live animals
-- ---------------------------------------------------------------------------
--
-- `archiveOwner` refuses to archive a household that still has registered
-- animals, and `restorePet` refuses to restore an animal into an archived
-- household. Both are correct, and both were the ONLY thing enforcing the
-- invariant.
--
-- The comment justifying the first said it was "referential integrity,
-- mirroring `on delete restrict` on pets.owner_id". That constraint governs
-- DELETE. Archiving is an UPDATE of `archived_at`, so it never fires, and
-- nothing in the schema stood behind the application.
--
-- ## What the state actually costs
--
-- Stated by the application's own comment, and it is worth keeping: an
-- archived owner with live pets leaves those animals attached to a household
-- that appears nowhere -- findable by SCAN, and with no reachable owner
-- record. For a rabies programme that is the one lookup that must not fail:
-- somebody has been bitten, the collar resolves to the animal, and there is no
-- household to contact.
--
-- ## Why it belongs here rather than only in the action
--
-- `schema-invariants.sql` states the standard this is held to: constraints
-- "must hold for the superuser, for a migration, for a maintenance script run
-- at 2am by someone in a hurry. A constraint that only binds the application
-- is a convention, and conventions are what this file exists to replace."
--
-- There is one archive path today. The failure this guards is a second one --
-- a bulk import, an RPC, a hand-run UPDATE to fix something else -- written by
-- somebody who never reads `archive.ts` because they are not touching it.
--
-- ## Both directions, because either one produces the same orphan
--
-- Archiving the household while animals are live, and restoring an animal into
-- an archived household, are the same state reached from two sides. Guarding
-- one and trusting the other is how the application would have been wrong if
-- `restorePet` had been written a week later.
--
-- Restoring a household is deliberately NOT guarded: a live household with
-- archived animals is an ordinary, correct state -- every animal it had has
-- been archived, and the household stays reachable.

create or replace function public.tg_archive_keeps_households_whole()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_live integer;
begin
  if tg_table_name = 'owners' then
    -- Only the transition INTO archived is checked. An already-archived row
    -- being updated for some other reason must not be refused, or an
    -- unrelated correction becomes impossible.
    if new.archived_at is not null and old.archived_at is null then
      select count(*) into v_live
        from public.pets p
       where p.owner_id = new.id
         and p.archived_at is null;

      if v_live > 0 then
        raise exception
          'household % still has % registered animal(s); archive or reassign them first',
          new.id, v_live
          using errcode = 'foreign_key_violation';
      end if;
    end if;

    return new;
  end if;

  -- pets: only the transition OUT of archived.
  if new.archived_at is null and old.archived_at is not null then
    if exists (
      select 1 from public.owners o
       where o.id = new.owner_id
         and o.archived_at is not null
    ) then
      raise exception
        'animal % belongs to an archived household; restore the household first', new.id
        using errcode = 'foreign_key_violation';
    end if;
  end if;

  return new;
end;
$fn$;

comment on function public.tg_archive_keeps_households_whole is
  'Refuses an archive or restore that would leave a live animal under an archived household.';

revoke all on function public.tg_archive_keeps_households_whole()
  from public, anon, authenticated;

drop trigger if exists archive_keeps_households_whole on public.owners;
create trigger archive_keeps_households_whole
  before update of archived_at on public.owners
  for each row execute function public.tg_archive_keeps_households_whole();

drop trigger if exists archive_keeps_households_whole on public.pets;
create trigger archive_keeps_households_whole
  before update of archived_at on public.pets
  for each row execute function public.tg_archive_keeps_households_whole();
