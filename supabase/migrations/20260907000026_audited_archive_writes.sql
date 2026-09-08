-- ---------------------------------------------------------------------------
-- An archive or restore and its audit entry commit together
-- ---------------------------------------------------------------------------
--
-- Deployment checklist item 22, continued. After permission changes, this is
-- where a missing entry costs most: archiving is this project's substitute for
-- deletion, so a record vanishing from every search with nothing saying who
-- removed it or why is exactly the event somebody would come looking for.
--
-- ## Why these return an OUTCOME rather than the row
--
-- `setArchiveState` reads the row back through a column list that includes a
-- join -- `barangays ( name )` -- and the caller maps PostgREST's nested shape.
-- Rebuilding that in SQL would duplicate a shape owned by the query, which is
-- the same mistake as rebuilding the audit snapshots in SQL, one layer along.
--
-- So these do the write and the entry together and answer with what happened.
-- The caller re-reads the row through the select it already had. That is a
-- second round trip, and it is a READ: the thing that had to be atomic is the
-- change and the record of it, and it is.
--
-- ## Three answers, because the caller gives three different sentences
--
--   * `not_found`  -- no such row, or none this caller may see.
--   * `unchanged`  -- it is already in the state asked for. Archiving twice is
--                     not an error worth an audit entry, and restoring
--                     something that was never archived is not a restore.
--   * `updated`    -- the row moved, and an entry was written with it.
--
-- No entry is written for the first two. An audit trail claiming a change that
-- never happened is worse than a gap: a gap is a question, a false entry is an
-- answer.
--
-- ## Two functions rather than one taking a table name
--
-- One function would need dynamic SQL to name the table, which is a generic
-- table writer wearing a narrow signature. Two explicit bodies cost a little
-- repetition and cannot be pointed at anything else.
--
-- SECURITY INVOKER throughout, so `owners_update` and `pets_update` still
-- decide. `archive_keeps_households_whole` also still fires -- and because it
-- raises inside this transaction, a refused archive takes its audit entry with
-- it rather than recording something the database then rejected.

/**
 * Archive or restore a household, and record it, in one transaction.
 */
create or replace function public.set_owner_archive_audited(
  p_id uuid,
  p_archived boolean,
  p_archive_reason text,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns text
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_currently_archived boolean;
begin
  select (o.archived_at is not null) into v_currently_archived
    from public.owners o
   where o.id = p_id;

  if v_currently_archived is null then
    return 'not_found';
  end if;

  if v_currently_archived = p_archived then
    return 'unchanged';
  end if;

  update public.owners o
     set archived_at = case when p_archived then now() else null end,
         archive_reason = case when p_archived then p_archive_reason else null end
   where o.id = p_id;

  /*
    Visible to this caller but not writable by them. RLS decided that, and the
    entry must not claim a change that did not happen.
  */
  if not found then
    return 'not_found';
  end if;

  perform public.record_audit(p_action, 'owners', p_id, p_reason, p_before, p_after);
  return 'updated';
end;
$fn$;

comment on function public.set_owner_archive_audited is
  'Archives or restores a household and writes its audit entry in one transaction.';

revoke all on function public.set_owner_archive_audited(uuid, boolean, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.set_owner_archive_audited(uuid, boolean, text, text, text, jsonb, jsonb)
  to authenticated;

/**
 * Archive or restore an animal, and record it, in one transaction.
 */
create or replace function public.set_pet_archive_audited(
  p_id uuid,
  p_archived boolean,
  p_archive_reason text,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns text
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_currently_archived boolean;
begin
  select (p.archived_at is not null) into v_currently_archived
    from public.pets p
   where p.id = p_id;

  if v_currently_archived is null then
    return 'not_found';
  end if;

  if v_currently_archived = p_archived then
    return 'unchanged';
  end if;

  update public.pets p
     set archived_at = case when p_archived then now() else null end,
         archive_reason = case when p_archived then p_archive_reason else null end
   where p.id = p_id;

  if not found then
    return 'not_found';
  end if;

  perform public.record_audit(p_action, 'pets', p_id, p_reason, p_before, p_after);
  return 'updated';
end;
$fn$;

comment on function public.set_pet_archive_audited is
  'Archives or restores an animal and writes its audit entry in one transaction.';

revoke all on function public.set_pet_archive_audited(uuid, boolean, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.set_pet_archive_audited(uuid, boolean, text, text, text, jsonb, jsonb)
  to authenticated;
