-- ===========================================================================
-- Rules the schema already stated, now enforced for direct writes as well.
--
-- 1. A vaccination record is corrected, never edited or deleted. The table's
--    own header says so, and `correct_vaccination_audited` archives the
--    original and inserts its replacement. But `vaccinations_manage` is FOR
--    ALL, so anyone holding manage_vaccinations could rewrite a dose in place
--    or delete a record outright through the API, with no audit entry and no
--    trace of what it said before. A signed-in caller may now only archive a
--    live record; its clinical content, and an archived record, are fixed.
--
-- 2. No live animal sits under an archived household. Migration 024 enforced
--    this for archive and restore only, so a pet could still be created under
--    an archived household, or moved into one. The pets half of the trigger
--    now fires on insert and on an owner change too, and holds the household
--    row while it checks, so a concurrent archive cannot slip between.
--
-- 3. A photo belongs to one pet. `pets.photo_path` was free text with no
--    uniqueness: any staff member could create a pet pointing at another
--    animal's photo, which broke that photo's page (the lookup expects one
--    pet) and set up the real one to be hard-deleted when an editor later
--    replaced the decoy's photo. Paths now have the shape the upload route
--    produces, are unique, and are never set on insert — only the audited
--    photo route sets them, after uploading.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- 1. Vaccination records: correct, never edit or delete
-- ---------------------------------------------------------------------------

create or replace function public.tg_vaccination_records_correct_only()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  /*
    Only a signed-in caller is held to this; migrations and the service role
    act as other roles. The bookkeeping columns the version and author
    triggers maintain are left out of the comparison.
  */
  if current_user <> 'authenticated' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  if tg_op = 'DELETE' then
    raise exception 'Vaccination records are corrected, never deleted.' using errcode = '42501';
  end if;

  if old.archived_at is not null
     or new.archived_at is null
     or (to_jsonb(new) - array['archived_at', 'archived_by', 'archive_reason',
                               'updated_at', 'updated_by', 'version'])
        is distinct from
        (to_jsonb(old) - array['archived_at', 'archived_by', 'archive_reason',
                               'updated_at', 'updated_by', 'version']) then
    raise exception 'A vaccination record can only be archived by a correction; its details do not change.'
      using errcode = '42501';
  end if;

  return new;
end;
$fn$;

revoke all on function public.tg_vaccination_records_correct_only() from public, anon, authenticated;

drop trigger if exists vaccination_records_correct_only on public.vaccination_records;
create trigger vaccination_records_correct_only
  before update or delete on public.vaccination_records
  for each row execute function public.tg_vaccination_records_correct_only();

-- ---------------------------------------------------------------------------
-- 2. Live animals only under live households
-- ---------------------------------------------------------------------------

/*
  Runs with the owner's rights now. The pets branch reads the household as it is, not as
  the caller may see it: field personnel cannot see an archived household, so
  under their own permissions the lookup found nothing and let the insert
  through. Execute is revoked from every client role; only the trigger runs it.
*/
create or replace function public.tg_archive_keeps_households_whole()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_live           integer;
  v_owner_archived boolean;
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

  /*
    pets: any write that leaves a LIVE animal attached to a household — a new
    animal, a restore, or a move to another household — needs that household
    to be live. `for share` holds the household while this transaction runs,
    so an archive of it waits rather than racing past this check.
  */
  if new.archived_at is null
     and (tg_op = 'INSERT'
          or old.archived_at is not null
          or new.owner_id is distinct from old.owner_id) then
    select o.archived_at is not null into v_owner_archived
      from public.owners o
     where o.id = new.owner_id
       for share;

    if coalesce(v_owner_archived, false) then
      raise exception
        'animal % belongs to an archived household; restore the household first', new.id
        using errcode = 'foreign_key_violation';
    end if;
  end if;

  return new;
end;
$fn$;

revoke all on function public.tg_archive_keeps_households_whole() from public, anon, authenticated;

drop trigger if exists archive_keeps_households_whole on public.pets;
create trigger archive_keeps_households_whole
  before insert or update of archived_at, owner_id on public.pets
  for each row execute function public.tg_archive_keeps_households_whole();

-- ---------------------------------------------------------------------------
-- 3. One photo, one pet
-- ---------------------------------------------------------------------------

alter table public.pets
  add constraint pets_photo_path_shape
  check (photo_path is null or photo_path ~ '^[0-9a-f]{32}\.(jpeg|png)$');

create unique index if not exists pets_photo_path_unique
  on public.pets (photo_path) where photo_path is not null;

drop policy if exists pets_insert on public.pets;
create policy pets_insert on public.pets
  for insert to authenticated
  with check (
    public.is_active_staff()
    and registration_status = 'verified'
    and photo_path is null
    and photo_thumb_path is null
  );
