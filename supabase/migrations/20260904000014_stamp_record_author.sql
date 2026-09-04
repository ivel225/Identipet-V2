-- ===========================================================================
-- `created_by` and `updated_by` were true for some records and null for
-- others, depending on which door the record came in through.
--
--   * Seeded rows carry them, because seed.sql sets them explicitly.
--   * Rows created by the offline sync carry them, because
--     `apply_sync_operation` sets `created_by` in SQL.
--   * Rows created through the WEB UI carry neither. `createOwner`,
--     `updateOwner`, `createPet` and `updatePet` build their column lists in
--     TypeScript and those columns are not in them.
--
-- Verified rather than inferred: a household registered through the real form
-- against a live database came back with `created_by is null` and
-- `updated_by is null`, while every seeded household beside it had both.
--
-- Nothing breaks. Both columns are nullable, so the write succeeds and the
-- absence is silent — which is the problem. A column that is populated for
-- some rows and empty for others is worse than one that is consistently
-- empty: "which households did this officer register?" returns the
-- field-captured ones and quietly omits the rest, and the answer looks
-- complete.
--
-- The information is not lost — `audit_events` records the actor for
-- `owner.created` either way — but the column reads as authoritative and is
-- not.
--
-- ## Why coalesce rather than overwrite
--
-- Migration 013 stamps `profile_capability_grants.granted_by` unconditionally,
-- because there the value IS the security property: "who gave this person
-- export access" must not be something the granter can choose.
--
-- These are different. They are ordinary provenance on a household record, and
-- the seed and any future migration legitimately write rows with no
-- authenticated caller at all — `auth.uid()` is null there, and overwriting
-- would erase attribution the seed states deliberately.
--
-- So: the authenticated caller wins when there is one, and what was supplied
-- stands when there is not. A signed-in caller therefore cannot attribute a
-- record to somebody else, and `supabase db reset` keeps saying what it means.
-- ===========================================================================

create or replace function public.stamp_record_author()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.updated_by := coalesce(auth.uid(), new.updated_by);
  else
    /*
      `created_by` is left alone on update. It records who created the record,
      and the person amending it is not that — `updated_by` is where they go.
    */
    new.updated_by := coalesce(auth.uid(), new.updated_by);
  end if;

  return new;
end;
$$;

comment on function public.stamp_record_author is
  'Fills created_by/updated_by from the signed-in caller, so the column means the same thing whichever path wrote the row.';

drop trigger if exists stamp_record_author on public.owners;
create trigger stamp_record_author
  before insert or update on public.owners
  for each row execute function public.stamp_record_author();

drop trigger if exists stamp_record_author on public.pets;
create trigger stamp_record_author
  before insert or update on public.pets
  for each row execute function public.stamp_record_author();

drop trigger if exists stamp_record_author on public.vaccination_records;
create trigger stamp_record_author
  before insert or update on public.vaccination_records
  for each row execute function public.stamp_record_author();
