-- ============================================================================
-- IdentiPet — Migration 005
-- Vaccine catalog reference data.
--
-- This is reference data the APPLICATION LOGIC depends on, not sample data.
-- The vaccination form offers this list and proposes booster dates from these
-- intervals, so an empty table is not "no seed data yet" — it is a form with
-- no options in it. That makes this a migration rather than a seed script: it
-- has to exist in every environment, not only after a local `db reset`.
--
-- It must stay in step with `packages/domain/src/vaccines.ts`, which is what
-- the app actually reads today while there is no database. The parity is
-- asserted by apps/web/tests/unit/vaccine-catalog-parity.test.ts, which fails
-- if either side gains, loses, or changes an entry without the other.
--
-- Idempotent. Re-running updates in place rather than erroring, so this can be
-- edited and replayed while the schedule is still being agreed with the city
-- veterinary office.
--
-- Codes are permanent. Renaming a `name` is safe; changing a `code` orphans
-- every record that referenced it.
-- ============================================================================

insert into public.vaccine_catalog (code, name, species, default_interval_days, active)
values
  ('rabies',     'Anti-Rabies',
   '{dog,cat}',       365, true),

  ('dhppil',     'DHPPiL (Distemper, Hepatitis, Parainfluenza, Parvovirus, Leptospirosis)',
   '{dog}',           365, true),

  ('dhpp',       'DHPP (Distemper, Hepatitis, Parainfluenza, Parvovirus)',
   '{dog}',           365, true),

  ('lepto',      'Leptospirosis (standalone)',
   '{dog}',           365, true),

  ('bordetella', 'Bordetella (kennel cough)',
   '{dog}',           182, true),

  ('fvrcp',      'FVRCP (Feline Viral Rhinotracheitis, Calicivirus, Panleukopenia)',
   '{cat}',           365, true),

  ('felv',       'Feline Leukaemia (FeLV)',
   '{cat}',           365, true),

  ('deworm',     'Deworming (recorded alongside vaccination)',
   '{dog,cat,other}',  90, true)

on conflict (code) do update
  set name                  = excluded.name,
      species               = excluded.species,
      default_interval_days = excluded.default_interval_days,
      active                = excluded.active;

-- Anything previously seeded and since removed from the catalog is deactivated
-- rather than deleted. Existing vaccination records name these vaccines, and a
-- deleted row would make historical entries unexplainable.
update public.vaccine_catalog
   set active = false
 where code not in (
   'rabies', 'dhppil', 'dhpp', 'lepto', 'bordetella', 'fvrcp', 'felv', 'deworm'
 );

comment on table public.vaccine_catalog is
  'Reference data seeded by migration 005. Mirrored in packages/domain/src/vaccines.ts; the two are kept in step by a parity test. Codes are permanent.';
