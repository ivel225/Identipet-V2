-- ===========================================================================
-- The RLS policy matrix.
--
-- This is the project's own hard gate: "100% of unauthorized actions blocked."
-- Everything else in this repository is application-level. Row Level Security
-- is the layer that actually stops a household's address reaching someone who
-- should not have it, and until this file ran, not one line of that SQL had
-- ever executed.
--
-- Runs entirely inside one transaction and rolls back, so it is repeatable and
-- leaves nothing behind.
--
-- Two kinds of refusal, and they are NOT interchangeable:
--
--   * A row the policy hides simply does not appear. SELECT returns zero rows
--     and raises nothing. A test that only checks for an error would pass
--     while reading everything.
--   * A write the policy forbids RAISES 42501. So does reading a column that
--     has been revoked.
--
-- The probes below therefore measure visible ROWS for reads and caught ERRORS
-- for writes, and never assume one implies the other.
-- ===========================================================================

begin;

set local client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- Personas
-- ---------------------------------------------------------------------------

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       email, 'x', now(), now(), now()
from (values
  ('11111111-1111-4111-8111-111111111111'::uuid, 'admin@test.local'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@test.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@test.local'),
  ('44444444-4444-4444-8444-444444444444'::uuid, 'gone@test.local'),
  -- The subject of the "an administrator may create staff" probe. Its
  -- auth.users row is made here rather than in the probe: Supabase Auth owns
  -- that table and no application role writes to it, so including it in the
  -- probe measured the wrong thing.
  ('55555555-5555-4555-8555-555555555555'::uuid, 'new@test.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('11111111-1111-4111-8111-111111111111', 'Ana Reyes',     'administrator',   true,  null),
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos',     'veterinary_staff', true, null),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',      'field_personnel',  true, null),
  -- Deactivated staff are the case most easily missed: the row still exists,
  -- the credential may still be valid, and every policy hangs off is_active_staff().
  ('44444444-4444-4444-8444-444444444444', 'Former Officer', 'administrator',  false, now());

-- ---------------------------------------------------------------------------
-- Data to protect
-- ---------------------------------------------------------------------------

-- Migration 006 already seeds the real Cagayan de Oro barangays, so this uses
-- one of those rather than inventing a duplicate code.

insert into public.owners (id, first_name, last_name, contact_number, address_line,
                           barangay_id, registration_status,
                           household_location, location_accuracy_m, location_source,
                           location_consent_at)
values (
  'bbbbbbbb-0000-4000-8000-000000000001',
  'Carmela', 'Aquino', '+63 917 555 0101', '12 Corrales Avenue',
  'b1000000-0000-4000-8000-000000000001', 'verified',
  public.make_household_point(124.6412, 8.4761), 8, 'device_gps', now()
);

insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('cccccccc-0000-4000-8000-000000000001',
        'bbbbbbbb-0000-4000-8000-000000000001',
        'Bantay', 'dog', 'male', 'verified');

-- ---------------------------------------------------------------------------
-- Probes
-- ---------------------------------------------------------------------------

create temporary table results (
  id            serial primary key,
  persona       text not null,
  what          text not null,
  expected      text not null,
  actual        text not null,
  passed        boolean generated always as (expected = actual) stored
) on commit drop;

/*
  Count rows visible to a persona.

  SECURITY INVOKER, and it must stay that way: a definer function would run as
  the owner and bypass every policy this file exists to test, reporting a clean
  matrix for a database with no protection at all.
*/
create or replace function pg_temp.rows_visible(p_uid uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  execute 'select count(*) from (' || p_sql || ') q' into n;
  execute 'reset role';
  return n::text;
exception when others then
  execute 'reset role';
  -- A read that raises is a revoked COLUMN, not a hidden row. Reported as its
  -- own outcome so the two are never confused.
  return 'RAISED ' || sqlstate;
end $$;

/** Attempt a write and report whether the policy let it through. */
create or replace function pg_temp.write_allowed(p_uid uuid, p_sql text)
returns text
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  execute p_sql;
  execute 'reset role';
  return 'ALLOWED';
exception when others then
  execute 'reset role';
  return 'DENIED';
end $$;

/** Everything an anonymous caller can reach. */
create or replace function pg_temp.rows_visible_anon(p_sql text)
returns text
language plpgsql
as $$
declare
  n bigint;
begin
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  execute 'select count(*) from (' || p_sql || ') q' into n;
  execute 'reset role';
  return n::text;
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

\set admin '''11111111-1111-4111-8111-111111111111'''
\set vet   '''22222222-2222-4222-8222-222222222222'''
\set field '''33333333-3333-4333-8333-333333333333'''
\set gone  '''44444444-4444-4444-8444-444444444444'''
\set owner '''bbbbbbbb-0000-4000-8000-000000000001'''

-- === Anonymous sees nothing, anywhere ======================================
-- The brief's flat rule: no exact household point in anonymous or public
-- results. Asserted for every table holding anything, not only owners.
--
-- The expected outcome is a RAISED 42501, not zero rows, and the difference
-- matters. Migration 004 revokes every privilege on the schema from `anon`, so
-- the refusal happens at the GRANT layer before any row policy is consulted —
-- a harder stop than a policy that filters rows away. This file originally
-- expected '0' here, which would have passed just as happily against a
-- database where anon held SELECT and the policies merely hid everything.

insert into results (persona, what, expected, actual) values
  ('anon', 'read owners',              'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.owners')),
  ('anon', 'read pets',                'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.pets')),
  ('anon', 'read profiles',            'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.profiles')),
  ('anon', 'read barangays',           'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.barangays')),
  ('anon', 'read audit_events',        'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.audit_events')),
  ('anon', 'read scan_events',         'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.scan_events')),
  ('anon', 'read vaccination_records', 'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.vaccination_records')),
  ('anon', 'read nfc_tags',            'RAISED 42501', pg_temp.rows_visible_anon('select 1 from public.nfc_tags'));

-- === The exact household point =============================================
-- Revoked at COLUMN level from `authenticated`, so even a role that may read
-- the owner row cannot select these two columns. That is a stronger guarantee
-- than a row policy and is tested separately from one.

insert into results (persona, what, expected, actual) values
  ('administrator', 'select household_location column directly', 'RAISED 42501',
     pg_temp.rows_visible(:admin, 'select household_location from public.owners')),
  ('veterinary_staff', 'select household_location column directly', 'RAISED 42501',
     pg_temp.rows_visible(:vet, 'select household_location from public.owners')),
  ('field_personnel', 'select household_location column directly', 'RAISED 42501',
     pg_temp.rows_visible(:field, 'select household_location from public.owners')),
  ('field_personnel', 'select location_accuracy_m column directly', 'RAISED 42501',
     pg_temp.rows_visible(:field, 'select location_accuracy_m from public.owners'));

-- The sanctioned path. Field personnel hold no capability and have not
-- scanned, so they get an EMPTY SET — indistinguishable from "no location on
-- file", which is deliberate: a refusal must not be identifiable as a refusal.

insert into results (persona, what, expected, actual) values
  ('administrator', 'get_household_location', '1',
     pg_temp.rows_visible(:admin, 'select * from public.get_household_location(' || quote_literal(:owner) || ')')),
  ('veterinary_staff', 'get_household_location', '1',
     pg_temp.rows_visible(:vet, 'select * from public.get_household_location(' || quote_literal(:owner) || ')')),
  ('field_personnel', 'get_household_location without a scan', '0',
     pg_temp.rows_visible(:field, 'select * from public.get_household_location(' || quote_literal(:owner) || ')')),
  ('deactivated', 'get_household_location', '0',
     pg_temp.rows_visible(:gone, 'select * from public.get_household_location(' || quote_literal(:owner) || ')'));

-- === Field personnel EARN a household, one at a time =======================
--
-- The subtlest rule in the schema, and the one the whole exact-location design
-- rests on. Field personnel hold no capability; a successful scan of an
-- animal grants its household's coordinates, for sixty minutes, and nothing
-- else. Testing only the refusal would leave the grant itself unproven — a
-- policy that refused everyone would have passed the probes above.
--
-- Three cases, because there are three ways this can be wrong: it can fail to
-- grant, it can grant for too long, and it can grant the wrong household.

-- A scan of THIS owner's pet, just now.
insert into public.scan_events (occurred_at, pet_id, actor_id, result, source)
values (now(), 'cccccccc-0000-4000-8000-000000000001',
        '33333333-3333-4333-8333-333333333333', 'known', 'online');

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'get_household_location AFTER scanning that owner''s pet', '1',
     pg_temp.rows_visible(:field,
       'select * from public.get_household_location(' || quote_literal(:owner) || ')'));

-- Age that same scan past the window. `location_scan_window()` is 60 minutes,
-- so this is the difference between "recently" and "at some point".
update public.scan_events
   set occurred_at = now() - interval '61 minutes'
 where pet_id = 'cccccccc-0000-4000-8000-000000000001';

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'get_household_location 61 minutes after the scan', '0',
     pg_temp.rows_visible(:field,
       'select * from public.get_household_location(' || quote_literal(:owner) || ')'));

-- A fresh scan again, but of an animal belonging to somebody else. Access is
-- per household, so this must grant nothing for the first owner.
insert into public.owners (id, first_name, last_name, contact_number, address_line,
                           barangay_id, registration_status,
                           household_location, location_accuracy_m, location_source,
                           location_consent_at)
values ('bbbbbbbb-0000-4000-8000-000000000002', 'Imelda', 'Ocampo', '+63 917 555 0102',
        '4 Velez Street', 'b1000000-0000-4000-8000-000000000001', 'verified',
        public.make_household_point(124.6500, 8.4800), 6, 'device_gps', now());

insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('cccccccc-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000002',
        'Bruno', 'dog', 'male', 'verified');

insert into public.scan_events (occurred_at, pet_id, actor_id, result, source)
values (now(), 'cccccccc-0000-4000-8000-000000000002',
        '33333333-3333-4333-8333-333333333333', 'known', 'online');

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'scanning one household does not unlock another', '0',
     pg_temp.rows_visible(:field,
       'select * from public.get_household_location(' || quote_literal(:owner) || ')')),
  ('field_personnel', 'the household actually scanned IS unlocked', '1',
     pg_temp.rows_visible(:field,
       'select * from public.get_household_location(''bbbbbbbb-0000-4000-8000-000000000002'')'));

-- A scan that did not resolve grants nothing. Only `known` counts — otherwise
-- waving a phone at an unregistered tag would open a household.
update public.scan_events set result = 'unknown'
 where pet_id = 'cccccccc-0000-4000-8000-000000000002';

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'an unresolved scan grants nothing', '0',
     pg_temp.rows_visible(:field,
       'select * from public.get_household_location(''bbbbbbbb-0000-4000-8000-000000000002'')'));

-- === A deactivated account is not a member of staff ========================
-- The row survives deactivation because audit and scan history reference it.
-- Every policy hangs off is_active_staff(), so this is the case where a stale
-- credential either stops working or quietly does not.

insert into results (persona, what, expected, actual) values
  ('deactivated', 'read owners',  '0', pg_temp.rows_visible(:gone, 'select 1 from public.owners')),
  ('deactivated', 'read pets',    '0', pg_temp.rows_visible(:gone, 'select 1 from public.pets')),
  ('deactivated', 'read barangays','0', pg_temp.rows_visible(:gone, 'select 1 from public.barangays')),
  ('deactivated', 'insert an owner', 'DENIED', pg_temp.write_allowed(:gone,
     $q$insert into public.owners (first_name, last_name, registration_status)
        values ('Should', 'NotExist', 'verified')$q$));

-- === Active staff can read the register ====================================

/*
  Expected is the real count rather than a literal.

  Every active staff role may read the whole register — the protection is on
  the location COLUMNS, not on the rows. A hardcoded number here broke the
  moment the entitlement probes above added a second household, and the
  temptation is then to bump the literal, which quietly converts "sees
  everything" into "sees exactly two". Asking the table keeps the assertion
  saying what it means.
*/
insert into results (persona, what, expected, actual) values
  ('administrator',    'reads the whole register',
     (select count(*)::text from public.owners), pg_temp.rows_visible(:admin, 'select 1 from public.owners')),
  ('veterinary_staff', 'reads the whole register',
     (select count(*)::text from public.owners), pg_temp.rows_visible(:vet,   'select 1 from public.owners')),
  ('field_personnel',  'reads the whole register',
     (select count(*)::text from public.owners), pg_temp.rows_visible(:field, 'select 1 from public.owners'));

-- === Capabilities, not roles, decide the exceptional actions ===============
-- manage_users belongs to administrators alone; veterinary staff hold five
-- capabilities and not this one.

insert into results (persona, what, expected, actual) values
  /*
    Only the public.profiles insert runs as the administrator. The matching
    auth.users row is created up in the fixtures, as postgres, because writing
    to the auth schema is not something any application role does — Supabase
    Auth owns those rows. An earlier version put both statements in the probe
    and reported DENIED, which looked exactly like a policy refusal and was
    actually the test reaching for a table no persona can write.
  */
  ('administrator', 'insert a profile (manage_users)', 'ALLOWED', pg_temp.write_allowed(:admin,
     $q$insert into public.profiles (id, display_name, role)
        values ('55555555-5555-4555-8555-555555555555', 'New Officer', 'field_personnel')$q$)),
  ('veterinary_staff', 'insert a profile (no manage_users)', 'DENIED', pg_temp.write_allowed(:vet,
     $q$insert into public.profiles (id, display_name, role)
        values ('66666666-6666-4666-8666-666666666666', 'Sneaky', 'administrator')$q$)),
  ('field_personnel', 'insert a profile (no manage_users)', 'DENIED', pg_temp.write_allowed(:field,
     $q$insert into public.profiles (id, display_name, role)
        values ('77777777-7777-4777-8777-777777777777', 'Sneaky', 'administrator')$q$));

-- === A permission exception records who granted it, from the JWT ===========
/*
  `granted_by` is `not null` with no default, and nothing ever supplied it — so
  every permission exception written against PostgreSQL failed on the not-null
  constraint and the screen said "That exception could not be recorded". The
  mechanism the brief asks for, to represent exceptional permissions
  explicitly, had never worked against the database it runs on.

  The end-to-end suite could not see it: on fixtures the same function pushes
  an object into an array. `check:columns` could not either — every column the
  query NAMES exists; the defect was a column it did not name.

  Migration 013 stamps it from `auth.uid()` in a trigger. Both probes matter.
  The first is the defect. The second is why it is a trigger and not a default:
  a caller who supplies the column must not be able to attribute the grant to
  somebody else, because "who gave this person export access" is precisely the
  question an audit asks.
*/

insert into results (persona, what, expected, actual) values
  ('administrator', 'record a permission exception without naming an author', 'ALLOWED',
     pg_temp.write_allowed(:admin,
     $q$insert into public.profile_capability_grants (profile_id, capability, granted, reason)
        values ('a0000000-0000-4000-8000-000000000003', 'export_reports', true,
                'Weekly count for the city office.')$q$)),
  ('administrator', 'an exception naming somebody else as its author is still allowed', 'ALLOWED',
     pg_temp.write_allowed(:admin,
     $q$insert into public.profile_capability_grants
          (profile_id, capability, granted, reason, granted_by)
        values ('a0000000-0000-4000-8000-000000000004', 'view_audit_log', true,
                'Attempting to attribute this exception to somebody else.',
                'a0000000-0000-4000-8000-000000000002')$q$));

-- ...and the author it actually recorded is the caller, not the one supplied.
insert into results (persona, what, expected, actual)
select 'administrator',
       'the author recorded is the real caller, not the one the caller supplied',
       -- `admin` already carries its own quotes; :'admin' would double them.
       :admin,
       granted_by::text
from public.profile_capability_grants
where profile_id = 'a0000000-0000-4000-8000-000000000004'
  and capability = 'view_audit_log';

-- === A record records who created it, whichever door it came through =======
/*
  `created_by` and `updated_by` were populated for seeded rows and for rows the
  offline sync created, and null for anything registered through the web form —
  which builds its column list in TypeScript and does not include them. Nothing
  broke, because both are nullable; the column was simply true for some rows and
  empty for others, so "which households did this officer register?" answered
  with the field captures and silently omitted the rest.

  Migration 014 fills them from `auth.uid()`. `coalesce`, not overwrite, unlike
  `granted_by` in 013: there the value IS the security property, here the seed
  and future migrations legitimately write rows with no authenticated caller and
  their attribution must survive.
*/

-- Two statements, not one. Written as a single SELECT with the insert in a
-- subquery, PostgreSQL is free to scan `owners` before the function runs — and
-- it did, matching nothing and adding no probe at all, which reads exactly like
-- a suite that got smaller for no reason.
insert into results (persona, what, expected, actual) values
  ('veterinary_staff', 'register a household through an ordinary insert', 'ALLOWED',
     pg_temp.write_allowed(:vet,
     $q$insert into public.owners (first_name, last_name, registration_status)
        values ('Stamped', 'ByTrigger', 'verified')$q$));

insert into results (persona, what, expected, actual)
select 'veterinary_staff',
       'that household records who created it, without being told',
       :vet,
       -- Coalesced so a missing author shows as a readable mismatch in the
       -- table rather than as a not-null violation on `results.actual`, which
       -- reads like a broken test instead of a failing one.
       coalesce(created_by::text, 'nobody recorded')
from public.owners
where last_name = 'ByTrigger';

-- === Tag and archive events record who performed them ======================
/*
  Same sweep as `created_by`. The application writes the timestamp and left the
  actor beside it empty: a tag recorded `verified_at` and could not say who
  confirmed it, and an archived household recorded when and why and not who.
  `issued_by` and `revoked_by` were set by the SQL functions and null when the
  same action went through an ordinary insert, so the column meant different
  things depending on which door the row came in through.

  Migration 015 stamps them on the TRANSITION — re-saving a verified tag must
  not rewrite who verified it to whoever touched it last.
*/

/*
  An animal this probe registers, and not a seeded one.

  It used to name Kitty, on the reasoning that she carries no tag in the seed.
  True of a freshly reset database and false of one the end-to-end suite has
  run against, because that suite deliberately leaves its records behind — so
  `nfc_tags_one_active_per_pet` refused the insert and the probe reported the
  policy denying a write the policy allows. A gate that fails for that reason
  teaches whoever sees it to distrust the gate.

  The whole file rolls back, so this animal exists for the length of the
  transaction and no longer.
*/
insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('d0000000-0000-4000-8000-00000000beef',
        'c0000000-0000-4000-8000-000000000003',
        'Probe', 'dog', 'unknown', 'verified');

insert into results (persona, what, expected, actual) values
  ('veterinary_staff', 'issue a tag the ordinary way', 'ALLOWED', pg_temp.write_allowed(:vet,
     $q$insert into public.nfc_tags (pet_id, token_hash, status)
        values ('d0000000-0000-4000-8000-00000000beef', repeat('c', 64), 'issued')$q$)),
  ('veterinary_staff', 'verify it', 'ALLOWED', pg_temp.write_allowed(:vet,
     $q$update public.nfc_tags set status = 'active', verified_at = now()
        where token_hash = repeat('c', 64)$q$));

insert into results (persona, what, expected, actual)
select 'veterinary_staff', 'the tag records who issued it', :vet,
       coalesce(issued_by::text, 'nobody recorded')
from public.nfc_tags where token_hash = repeat('c', 64);

insert into results (persona, what, expected, actual)
select 'veterinary_staff', 'the tag records who verified it', :vet,
       coalesce(verified_by::text, 'nobody recorded')
from public.nfc_tags where token_hash = repeat('c', 64);

/*
  The household's animal goes first, and that ordering is not incidental.

  `archive_keeps_households_whole` refuses to archive a household that still
  has a live animal, because the resulting state is an animal findable by scan
  with no reachable owner record. Every seeded household has one animal, so
  this probe archives it first -- which is the same order the application
  enforces, and is itself an administrator write worth confirming.

  What is under test here is still the POLICY: whether an administrator may
  archive at all, and whether `archived_by` is stamped from the session. The
  constraint is covered by `schema-invariants.sql`, which owns it.
*/
insert into results (persona, what, expected, actual) values
  ('administrator', 'archive its animal first', 'ALLOWED', pg_temp.write_allowed(
     :admin,
     $q$update public.pets
          set archived_at = now(), archive_reason = 'Household moved out of the city.'
        where owner_id = 'c0000000-0000-4000-8000-000000000003'
          and archived_at is null$q$)),
  ('administrator', 'archive a household', 'ALLOWED', pg_temp.write_allowed(:admin,
     $q$update public.owners
          set archived_at = now(), archive_reason = 'Household moved out of the city.'
        where id = 'c0000000-0000-4000-8000-000000000003'$q$));

insert into results (persona, what, expected, actual)
select 'administrator', 'the household records who archived it', :admin,
       coalesce(archived_by::text, 'nobody recorded')
from public.owners where id = 'c0000000-0000-4000-8000-000000000003';

insert into results (persona, what, expected, actual) values
  ('administrator', 'restore it again', 'ALLOWED', pg_temp.write_allowed(:admin,
     $q$update public.owners set archived_at = null, archive_reason = null
        where id = 'c0000000-0000-4000-8000-000000000003'$q$)),
  /*
    And the animal after it, which leaves the fixture as it was found. The
    reverse order is refused -- an animal cannot be restored into an archived
    household -- so doing it here in the wrong order would fail for a reason
    that has nothing to do with policy.
  */
  ('administrator', 'restore its animal after it', 'ALLOWED', pg_temp.write_allowed(:admin,
     $q$update public.pets set archived_at = null, archive_reason = null
        where owner_id = 'c0000000-0000-4000-8000-000000000003'$q$));

/*
  Cleared on restore. A live record still carrying "archived by Ana" reads as
  archived to anything looking at that column rather than at `archived_at`.
*/
insert into results (persona, what, expected, actual)
select 'administrator', 'restoring clears who archived it', 'cleared',
       coalesce(archived_by::text, 'cleared')
from public.owners where id = 'c0000000-0000-4000-8000-000000000003';

-- === Every record is verified on save (migration 044) =====================
-- Any active member of staff creates records, and only as verified: the
-- draft/pending review step was retired. A draft is refused rather than
-- accepted, so a record cannot arrive in a status nothing can ever clear.

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'insert a verified owner', 'ALLOWED', pg_temp.write_allowed(:field,
     $q$insert into public.owners (first_name, last_name, registration_status)
        values ('Field', 'Capture', 'verified')$q$)),
  ('field_personnel', 'insert a DRAFT owner', 'DENIED', pg_temp.write_allowed(:field,
     $q$insert into public.owners (first_name, last_name, registration_status)
        values ('Still', 'Draft', 'draft')$q$)),
  ('veterinary_staff', 'insert a verified owner (has the capability)', 'ALLOWED',
     pg_temp.write_allowed(:vet,
     $q$insert into public.owners (first_name, last_name, registration_status)
        values ('Vet', 'Verified', 'verified')$q$));

-- === Reference data is administrator-only to write =========================

insert into results (persona, what, expected, actual) values
  ('veterinary_staff', 'write a barangay', 'DENIED', pg_temp.write_allowed(:vet,
     $q$insert into public.barangays (code, name) values ('X', 'Nowhere')$q$)),
  ('administrator', 'write a barangay', 'ALLOWED', pg_temp.write_allowed(:admin,
     $q$insert into public.barangays (code, name) values ('CDO-TEST-ONLY', 'Probe Barangay')$q$));

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

\echo ''
\echo '=== RLS policy matrix ==='
select
  case when passed then ' ok ' else 'FAIL' end as result,
  persona,
  what,
  expected,
  actual
from results
order by id;

\echo ''
select
  count(*) filter (where passed)     as passed,
  count(*) filter (where not passed) as failed,
  count(*)                           as total
from results;

-- A run that probes nothing must not look like a clean bill of health.
do $$
declare
  n_total  int;
  n_failed int;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;

  if n_total < 25 then
    raise exception 'only % probes ran; the matrix is not being exercised', n_total;
  end if;

  if n_failed > 0 then
    raise exception '% of % policy probes FAILED — see the table above', n_failed, n_total;
  end if;

  raise notice 'All % policy probes behaved as specified.', n_total;
end $$;

rollback;
