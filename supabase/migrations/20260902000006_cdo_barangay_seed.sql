-- ============================================================================
-- IdentiPet — Migration 006
-- Pilot area reference data: Cagayan de Oro City barangays.
--
-- The pilot runs in CAGAYAN DE ORO CITY, Misamis Oriental. These are real
-- barangays of that city, and like the vaccine catalog they are reference data
-- the application logic depends on rather than sample data: the owner form's
-- barangay selector, the map filter and two of the three CSV reports all read
-- this table, so an empty one is a broken form, not an unseeded database.
--
-- Cagayan de Oro has 80 barangays. Seeded here are the four in the pilot
-- scope. Adding the rest is an insert, not a schema change.
--
-- `boundary` is deliberately left NULL. `is_within_pilot_area()` in migration
-- 002 returns FALSE when no active barangay has a boundary — it refuses to
-- silently accept every point just because no polygon has been loaded. So
-- pilot-area validation stays OFF until real boundary geometry is imported,
-- which is the honest default: a check that passes everything is worse than a
-- check that is visibly not running.
--
-- Mirrored by `apps/web/src/lib/data/fixtures.ts`. The two are kept in step by
-- apps/web/tests/unit/reference-data-parity.test.ts.
--
-- Idempotent. Codes are permanent; renaming a `name` is safe, changing a
-- `code` orphans every record that referenced it.
-- ============================================================================

insert into public.barangays (id, code, name, active)
values
  ('b1000000-0000-4000-8000-000000000001', 'CDO-CARMEN',     'Barangay Carmen',     true),
  ('b1000000-0000-4000-8000-000000000002', 'CDO-LAPASAN',    'Barangay Lapasan',    true),
  ('b1000000-0000-4000-8000-000000000003', 'CDO-MACASANDIG', 'Barangay Macasandig', true),
  ('b1000000-0000-4000-8000-000000000004', 'CDO-KAUSWAGAN',  'Barangay Kauswagan',  true)

on conflict (code) do update
  set name   = excluded.name,
      active = excluded.active;

-- A barangay dropped from the pilot is deactivated, never deleted: owner
-- records point at it, and removing the row would make historical
-- registrations unexplainable.
update public.barangays
   set active = false
 where code not in (
   'CDO-CARMEN', 'CDO-LAPASAN', 'CDO-MACASANDIG', 'CDO-KAUSWAGAN'
 );

comment on table public.barangays is
  'Pilot-area reference data, seeded by migration 006 for Cagayan de Oro City. Mirrored in apps/web/src/lib/data/fixtures.ts and kept in step by a parity test. `boundary` is NULL until real geometry is imported, which keeps is_within_pilot_area() failing closed rather than accepting everything.';
