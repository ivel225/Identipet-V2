-- ===========================================================================
-- Schema invariants.
--
-- The policy matrix next door proves the database refuses the wrong PEOPLE.
-- This proves it refuses the wrong DATA — the constraints, triggers and
-- partial indexes that encode promises the brief makes and that no amount of
-- application-level testing can enforce, because the application is not the
-- only thing that will ever write to these tables.
--
-- Several of these are acceptance criteria in their own right:
--
--   * "At most one active tag per pet, with replacement history kept"
--   * "Store only a secure token hash" — never a plaintext token
--   * "Use soft archive/deactivate and audited corrections rather than hard
--      deletion" — so the audit trail must be append-only in the DATABASE,
--      not merely in the code that writes to it
--
-- Every probe runs as `postgres`. These are constraints, not policies: they
-- must hold for the superuser, for a migration, for a maintenance script run
-- at 2am by someone in a hurry. A constraint that only binds the application
-- is a convention, and conventions are what this file exists to replace.
--
-- Runs in one transaction and rolls back.
-- ===========================================================================

begin;

set local client_min_messages = warning;

create temporary table results (
  id       serial primary key,
  area     text not null,
  what     text not null,
  expected text not null,
  actual   text not null,
  passed   boolean generated always as (expected = actual) stored
) on commit drop;

/** Attempt a statement and report whether the database accepted it. */
create or replace function pg_temp.accepted(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return 'ACCEPTED';
exception when others then
  return 'REJECTED';
end $$;

-- ---------------------------------------------------------------------------
-- Fixtures
-- ---------------------------------------------------------------------------

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('11111111-1111-4111-8111-111111111111', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'inv@test.local', 'x', now(), now(), now());

insert into public.profiles (id, display_name, role, active)
values ('11111111-1111-4111-8111-111111111111', 'Ana Reyes', 'administrator', true);

insert into public.owners (id, first_name, last_name, contact_number, address_line,
                           barangay_id, registration_status)
values ('bbbbbbbb-0000-4000-8000-000000000001', 'Carmela', 'Aquino', '+63 917 555 0101',
        '12 Corrales Avenue', 'b1000000-0000-4000-8000-000000000001', 'verified');

insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('cccccccc-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
        'Bantay', 'dog', 'male', 'verified');

/*
  A second household with NO animals.

  The archive-coherence probes below only care whether a reason is required,
  and they used the household above -- which has a live animal, and is
  therefore refused outright now that `archive_keeps_households_whole` exists.
  Giving them a childless household keeps them testing the constraint they were
  written for, and leaves the household above live for the ordering-sensitive
  probes at the end of this file.
*/
insert into public.owners (id, first_name, last_name, contact_number, address_line,
                           barangay_id, registration_status)
values ('bbbbbbbb-0000-4000-8000-000000000002', 'Teodoro', 'Baluyot', '+63 917 555 0102',
        '48 Velez Street', 'b1000000-0000-4000-8000-000000000001', 'verified');

-- A 64-character lowercase hex string, the shape a SHA-256 digest has.
\set hash1 '''' 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90' ''''
\set hash2 '''' 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff' ''''
\set pet   '''cccccccc-0000-4000-8000-000000000001'''
\set owner '''bbbbbbbb-0000-4000-8000-000000000001'''

-- ---------------------------------------------------------------------------
-- One live tag per pet, and the history of the ones before it
-- ---------------------------------------------------------------------------

insert into public.nfc_tags (id, pet_id, token_hash, status, verified_at)
values ('11111111-0000-4000-8000-000000000001', :pet, :hash1, 'active', now());

insert into results (area, what, expected, actual) values
  ('tags', 'a second ACTIVE tag on the same pet', 'REJECTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (pet_id, token_hash, status, verified_at)
        values ('cccccccc-0000-4000-8000-000000000001',
                'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
                'active', now())$q$)),
  /*
    The partial index covers `issued` as well as `active`, so a pet cannot have
    a live tag and an unverified one waiting at the same time. Without this the
    "one tag" rule would be trivially defeated by leaving the second in the
    state before active.
  */
  ('tags', 'an ISSUED tag alongside an active one', 'REJECTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (pet_id, token_hash, status)
        values ('cccccccc-0000-4000-8000-000000000001',
                'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
                'issued')$q$));

-- Retire the first, then issue a replacement. The acceptance criterion is
-- "at most one active tag per pet, WITH REPLACEMENT HISTORY KEPT" — a schema
-- that enforced uniqueness by deleting the old row would satisfy half of it.
update public.nfc_tags
   set status = 'replaced', revoked_at = now(), revoked_reason = 'Collar lost'
 where id = '11111111-0000-4000-8000-000000000001';

insert into results (area, what, expected, actual) values
  ('tags', 'a replacement tag once the old one is retired', 'ACCEPTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (id, pet_id, token_hash, status, verified_at, replaced_tag_id)
        values ('11111111-0000-4000-8000-000000000002',
                'cccccccc-0000-4000-8000-000000000001',
                'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
                'active', now(), '11111111-0000-4000-8000-000000000001')$q$)),
  ('tags', 'the retired tag is still on file', '1',
     (select count(*)::text from public.nfc_tags
       where id = '11111111-0000-4000-8000-000000000001' and status = 'replaced')),
  ('tags', 'a tag that replaces itself', 'REJECTED', pg_temp.accepted(
     $q$update public.nfc_tags set replaced_tag_id = id
         where id = '11111111-0000-4000-8000-000000000002'$q$));

-- ---------------------------------------------------------------------------
-- Only a hash, never a token
-- ---------------------------------------------------------------------------
-- The brief is explicit: "Store only a secure token hash." The column is
-- constrained to 64 lowercase hex characters, so the plaintext payload the tag
-- actually carries cannot be written here even by mistake.

insert into results (area, what, expected, actual) values
  ('tags', 'a plaintext tag payload as the hash', 'REJECTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (pet_id, token_hash, status)
        values ('cccccccc-0000-4000-8000-000000000001',
                'identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90', 'revoked')$q$)),
  ('tags', 'a truncated digest', 'REJECTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (pet_id, token_hash, status)
        values ('cccccccc-0000-4000-8000-000000000001', 'a1b2c3d4', 'revoked')$q$)),
  ('tags', 'an uppercase digest', 'REJECTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (pet_id, token_hash, status)
        values ('cccccccc-0000-4000-8000-000000000001',
                'A1B2C3D4E5F60718293A4B5C6D7E8F90A1B2C3D4E5F60718293A4B5C6D7E8F90',
                'revoked')$q$)),
  ('tags', 'an active tag that was never verified', 'REJECTED', pg_temp.accepted(
     $q$insert into public.nfc_tags (pet_id, token_hash, status)
        values ('cccccccc-0000-4000-8000-000000000001',
                '00000000000000000000000000000000000000000000000000000000000000ff',
                'active')$q$));

-- ---------------------------------------------------------------------------
-- The audit trail is append-only in the DATABASE
-- ---------------------------------------------------------------------------
-- An audit trail the application promises not to edit is a promise. One the
-- database refuses to let anyone edit is a record. These triggers are the
-- difference, and they had never run.

insert into public.audit_events (actor_id, actor_role, action, entity_table, entity_id, reason)
values ('11111111-1111-4111-8111-111111111111', 'administrator', 'owner.created',
        'owners', 'bbbbbbbb-0000-4000-8000-000000000001', 'Registered at the barangay hall');

insert into results (area, what, expected, actual) values
  ('audit', 'rewriting an audit entry', 'REJECTED', pg_temp.accepted(
     $q$update public.audit_events set reason = 'Something less incriminating'$q$)),
  ('audit', 'deleting an audit entry', 'REJECTED', pg_temp.accepted(
     $q$delete from public.audit_events$q$));

/*
  A SEPARATE statement, and that is the whole point.

  This check was originally the third row of the INSERT above, and it could not
  fail. PostgreSQL evaluates a subquery against the snapshot taken when the
  statement began, so a count sitting beside the probes cannot see what those
  probes just did — it reported the row as intact while the sibling UPDATE had
  successfully rewritten it. Found by dropping the immutability trigger to
  check the suite noticed: the rewrite probe went red and this one stayed
  green, which is exactly the shape of an assertion that is measuring the past.
*/
insert into results (area, what, expected, actual) values
  ('audit', 'the entry survived both attempts, verbatim', '1',
     (select count(*)::text from public.audit_events
       where reason = 'Registered at the barangay hall'));

-- ---------------------------------------------------------------------------
-- Optimistic concurrency
-- ---------------------------------------------------------------------------
-- `version` is what stops two people saving over each other. It has to be
-- maintained by the database: a value the application increments is a value
-- the application can forget to increment.

insert into results (area, what, expected, actual) values
  ('concurrency', 'a new owner starts at version 1', '1',
     (select version::text from public.owners where id = 'bbbbbbbb-0000-4000-8000-000000000001'));

update public.owners set address_line = '14 Corrales Avenue'
 where id = 'bbbbbbbb-0000-4000-8000-000000000001';

insert into results (area, what, expected, actual) values
  ('concurrency', 'an update bumps the version without being asked', '2',
     (select version::text from public.owners where id = 'bbbbbbbb-0000-4000-8000-000000000001'));

-- A writer that supplies a stale version must not be able to force it back.
update public.owners set address_line = '16 Corrales Avenue', version = 1
 where id = 'bbbbbbbb-0000-4000-8000-000000000001';

insert into results (area, what, expected, actual) values
  ('concurrency', 'a caller cannot write the version backwards', '3',
     (select version::text from public.owners where id = 'bbbbbbbb-0000-4000-8000-000000000001')),
  ('concurrency', 'a sync UPDATE without a base version', 'REJECTED', pg_temp.accepted(
     $q$insert into public.sync_operations (client_operation_id, entity, operation, payload)
        values ('eeeeeeee-0000-4000-8000-000000000001', 'owner_draft', 'update', '{}'::jsonb)$q$));

-- ---------------------------------------------------------------------------
-- A location carries its provenance and its consent
-- ---------------------------------------------------------------------------
-- Coordinates without a recorded source cannot be judged later, and
-- coordinates without consent should never have been taken. Both are checks
-- rather than application rules, because the offline queue writes here too.

insert into results (area, what, expected, actual) values
  ('location', 'a point with no consent recorded', 'REJECTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, last_name, contact_number, address_line,
                                   barangay_id, registration_status,
                                   household_location, location_accuracy_m, location_source)
        values ('No', 'Consent', '+63 917 555 0111', '1 Nowhere',
                'b1000000-0000-4000-8000-000000000001', 'draft',
                public.make_household_point(124.64, 8.47), 8, 'device_gps')$q$)),
  ('location', 'a point with no source recorded', 'REJECTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, last_name, contact_number, address_line,
                                   barangay_id, registration_status,
                                   household_location, location_accuracy_m, location_consent_at)
        values ('No', 'Source', '+63 917 555 0112', '2 Nowhere',
                'b1000000-0000-4000-8000-000000000001', 'draft',
                public.make_household_point(124.64, 8.47), 8, now())$q$)),
  ('location', 'a household with no location at all', 'ACCEPTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, last_name, contact_number, address_line,
                                   barangay_id, registration_status)
        values ('Not', 'Located', '+63 917 555 0113', '3 Nowhere',
                'b1000000-0000-4000-8000-000000000001', 'draft')$q$));

-- ---------------------------------------------------------------------------
-- Whose day "not in the future" is measured in
-- ---------------------------------------------------------------------------
-- Cagayan de Oro is UTC+8 and every session that reaches these tables is UTC,
-- so for eight hours out of twenty-four — local midnight to eight in the
-- morning — `current_date` is still yesterday and a dose given TODAY was
-- refused as being in the future. Migration 017 measures the day where the
-- register is used.
--
-- The behavioural probes below are only decisive during those eight hours: for
-- the rest of the day the two answers agree, which is exactly why nothing
-- caught this. So the structural probe is the one that holds the fix in place —
-- it fails if the expression goes back to `current_date`, whatever time the
-- suite happens to run at.

insert into results (area, what, expected, actual)
select 'dates', 'the dose rule measures the day in the pilot city', 'Asia/Manila',
       case when pg_get_constraintdef(oid) like '%Asia/Manila%' then 'Asia/Manila' else 'UTC' end
  from pg_constraint
 where conrelid = 'public.vaccination_records'::regclass
   and conname = 'vaccination_records_administered_not_future';

insert into results (area, what, expected, actual)
select 'dates', 'the birth date rule measures the same day', 'Asia/Manila',
       case when pg_get_constraintdef(oid) like '%Asia/Manila%' then 'Asia/Manila' else 'UTC' end
  from pg_constraint
 where conrelid = 'public.pets'::regclass
   and conname = 'pets_birth_date_not_future';

insert into results (area, what, expected, actual) values
  ('dates', 'a dose given today, locally', 'ACCEPTED', pg_temp.accepted(
     $q$insert into public.vaccination_records (pet_id, vaccine_name, date_administered)
        values ('cccccccc-0000-4000-8000-000000000001', 'Rabies',
                (now() at time zone 'Asia/Manila')::date)$q$)),
  ('dates', 'a dose given tomorrow, locally', 'REJECTED', pg_temp.accepted(
     $q$insert into public.vaccination_records (pet_id, vaccine_name, date_administered)
        values ('cccccccc-0000-4000-8000-000000000001', 'Rabies',
                (now() at time zone 'Asia/Manila')::date + 1)$q$)),
  ('dates', 'an animal born today, locally', 'ACCEPTED', pg_temp.accepted(
     $q$update public.pets set birth_date = (now() at time zone 'Asia/Manila')::date
         where id = 'cccccccc-0000-4000-8000-000000000001'$q$)),
  ('dates', 'an animal born tomorrow, locally', 'REJECTED', pg_temp.accepted(
     $q$update public.pets set birth_date = (now() at time zone 'Asia/Manila')::date + 1
         where id = 'cccccccc-0000-4000-8000-000000000001'$q$));

-- ---------------------------------------------------------------------------
-- The generated name, and the input that would break it
-- ---------------------------------------------------------------------------
-- `full_name` is generated and the schema calls it the one canonical target for
-- search and duplicate detection. Its expression handles a NULL middle name and
-- mishandles a BLANK one: `coalesce(btrim('') || ' ', '')` yields a bare space,
-- so the stored name carries two spaces in the middle and the outer btrim
-- cannot reach them.
--
-- What that costs is not cosmetic. `listOwners` searches
-- `full_name ilike '%Ana Reyes%'`, which does not match `'Ana  Reyes'`, so the
-- household becomes unfindable by its own name. It is also where the two
-- backends disagree: the fixture store drops an empty part with
-- `filter(Boolean)` and produces the single-spaced name.
--
-- Migration 016 makes the input unreachable. These probe both directions,
-- because a constraint that refuses everything would satisfy the first alone.

insert into results (area, what, expected, actual) values
  ('names', 'a middle name that is present but empty', 'REJECTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, middle_name, last_name, registration_status)
        values ('Ana', '', 'Reyes', 'draft')$q$)),
  ('names', 'a middle name of nothing but spaces', 'REJECTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, middle_name, last_name, registration_status)
        values ('Ana', '   ', 'Reyes', 'draft')$q$)),
  ('names', 'no middle name at all', 'ACCEPTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, middle_name, last_name, registration_status)
        values ('Ana', null, 'Reyes', 'draft')$q$)),
  ('names', 'a real middle name', 'ACCEPTED', pg_temp.accepted(
     $q$insert into public.owners (first_name, middle_name, last_name, registration_status)
        values ('Ana', 'B.', 'Reyes', 'draft')$q$));

-- A separate statement: these read rows the statement above inserted, and a
-- single statement sees the snapshot from before it started.
insert into results (area, what, expected, actual)
select 'names', 'the name a missing middle produces', 'Ana Reyes',
       (select full_name from public.owners
         where first_name = 'Ana' and last_name = 'Reyes' and middle_name is null);

insert into results (area, what, expected, actual)
select 'names', 'the name a real middle produces', 'Ana B. Reyes',
       (select full_name from public.owners
         where first_name = 'Ana' and last_name = 'Reyes' and middle_name = 'B.');

-- ---------------------------------------------------------------------------
-- Soft archive and soft deactivation, coherently
-- ---------------------------------------------------------------------------
-- The brief asks for archive rather than deletion. A half-archived row — a
-- reason with no archive date, or a deactivated account with no record of when
-- — is how an archive becomes unauditable.
--
-- The reason itself stopped being compulsory in migration 041: a required
-- field bought "duplicate" typed to get past it rather than an explanation,
-- and the pilot owner decides office practice. What is still refused is the
-- INCOHERENT row — an explanation for an archive that never happened.

insert into results (area, what, expected, actual) values
  -- The CHILDLESS household, so this is measuring coherence and not the
  -- live-animal rule the probes at the end of this file cover.
  -- Was REJECTED until migration 041. Flipped deliberately, not relaxed by
  -- accident: the office may still insist on a reason, the database no longer
  -- does.
  ('archive', 'archiving without a reason', 'ACCEPTED', pg_temp.accepted(
     $q$update public.owners set archived_at = now()
         where id = 'bbbbbbbb-0000-4000-8000-000000000002'$q$)),
  ('archive', 'archiving with a reason', 'ACCEPTED', pg_temp.accepted(
     $q$update public.owners set archived_at = now(), archive_reason = 'Household moved away'
         where id = 'bbbbbbbb-0000-4000-8000-000000000002'$q$)),
  -- The half-written row is still refused, which is the half of this rule
  -- that was always doing the work.
  ('archive', 'a reason for an archive that did not happen', 'REJECTED', pg_temp.accepted(
     $q$update public.owners set archived_at = null, archive_reason = 'Household moved away'
         where id = 'bbbbbbbb-0000-4000-8000-000000000002'$q$)),
  ('archive', 'a deactivated account with no deactivation time', 'REJECTED', pg_temp.accepted(
     $q$update public.profiles set active = false
         where id = '11111111-1111-4111-8111-111111111111'$q$)),
  ('archive', 'an active account carrying a deactivation time', 'REJECTED', pg_temp.accepted(
     $q$update public.profiles set deactivated_at = now()
         where id = '11111111-1111-4111-8111-111111111111'$q$));

-- ---------------------------------------------------------------------------
-- An archived household must not hold live animals
-- ---------------------------------------------------------------------------

/*
  `archiveOwner` refuses to archive a household with registered animals, and
  `restorePet` refuses to restore an animal into an archived household. Both
  were the ONLY thing enforcing it, and the comment justifying the first said
  it mirrored `on delete restrict` on `pets.owner_id` -- a constraint that
  governs DELETE, while archiving is an UPDATE of `archived_at`, so it never
  fired.

  The state costs what that comment says it costs: an archived household with
  live animals leaves those animals attached to a household that appears
  nowhere, findable by SCAN and with no reachable owner record. For a rabies
  programme that is the one lookup that must not fail -- somebody has been
  bitten, the collar resolves to the animal, and there is no household to
  contact.

  Checked here because of this file's own standard: a constraint must hold for
  the superuser, for a migration, and for a maintenance script run at 2am by
  somebody in a hurry. There is one archive path today; the failure guarded
  against is a SECOND one, written by somebody who never reads `archive.ts`
  because they are not touching it.

  These four run in ORDER and each depends on the one before it: the household
  starts live with a live animal, and the sequence walks it down and back. They
  sit last in the file for that reason.
*/
insert into results (area, what, expected, actual) values
  ('archive', 'archiving a household that still has a live animal', 'REJECTED',
     pg_temp.accepted(
       $q$update public.owners set archived_at = now(), archive_reason = 'probe'
           where id = 'bbbbbbbb-0000-4000-8000-000000000001'$q$)),
  ('archive', 'archiving the animal itself', 'ACCEPTED',
     pg_temp.accepted(
       $q$update public.pets set archived_at = now(), archive_reason = 'probe'
           where id = 'cccccccc-0000-4000-8000-000000000001'$q$)),
  -- Now that nothing live hangs off it, the household may go.
  ('archive', 'archiving the household once its animals are archived', 'ACCEPTED',
     pg_temp.accepted(
       $q$update public.owners set archived_at = now(), archive_reason = 'probe'
           where id = 'bbbbbbbb-0000-4000-8000-000000000001'$q$)),
  /*
    The same orphan reached from the other side. Guarding only the archive
    direction is how the application would have been wrong if `restorePet` had
    been written a week later.
  */
  ('archive', 'restoring an animal into an archived household', 'REJECTED',
     pg_temp.accepted(
       $q$update public.pets set archived_at = null, archive_reason = null
           where id = 'cccccccc-0000-4000-8000-000000000001'$q$)),
  -- And the correct order works, which is what stops this being a rule that
  -- simply refuses everything.
  ('archive', 'restoring the household, then the animal', 'ACCEPTED',
     pg_temp.accepted(
       $q$update public.owners set archived_at = null, archive_reason = null
           where id = 'bbbbbbbb-0000-4000-8000-000000000001';
          update public.pets set archived_at = null, archive_reason = null
           where id = 'cccccccc-0000-4000-8000-000000000001'$q$));

/*
  A live household with ARCHIVED animals is deliberately allowed. Every animal
  it had has been archived and the household stays reachable, which is an
  ordinary end state rather than an orphan -- so a guard that refused it would
  make archiving an animal impossible.
*/
insert into results (area, what, expected, actual) values
  ('archive', 'a live household keeps its archived animals', 'ACCEPTED',
     pg_temp.accepted(
       $q$update public.pets set archived_at = now(), archive_reason = 'probe'
           where id = 'cccccccc-0000-4000-8000-000000000001'$q$));

-- ---------------------------------------------------------------------------
-- The duplicate list puts an identical name first
-- ---------------------------------------------------------------------------

/*
  `similarity` reaches 1 for two DIFFERENT strings whenever they share a
  trigram set, which repetition makes easy -- and the case is not contrived:
  `similarity('dela cruz', 'dela cruz cruz')` is exactly 1, and dela Cruz is one
  of the commonest surnames in the country.

  `find_similar_owners` ordered `score desc, o.id`, so on that tie the winner
  was whichever id sorted first: arbitrary. The household with the IDENTICAL
  name could therefore be listed below a near miss, in the list staff read --
  most-similar first -- to decide whether they are about to register a household
  twice.

  This lives here rather than in `check-duplicate-parity.mjs` because that gate
  cannot see ordering at all: against the seeded register every candidate
  matches at most one household, so there is nothing to order. It says so now.
  These two households are inserted for the tie and rolled back with the rest.
*/
insert into public.owners (id, first_name, last_name, contact_number, address_line,
                           barangay_id, registration_status)
/*
  The NEAR MISS deliberately takes the lower id.

  The ordering this replaced was `score desc, o.id`, so on a tie the smaller id
  won. With the exact match holding the smaller id the old rule would have put
  it first by luck and this probe would pass against the defect it exists to
  catch -- which is exactly what happened on the first attempt at this fixture.
  Giving the near miss the lower id makes the tiebreak choose wrongly, so the
  probe fails unless `exact` leads the ordering.
*/
values ('bbbbbbbb-0000-4000-8000-00000000dc01', 'Dela', 'Cruz Cruz', '+63 917 555 0201',
        '1 Divisoria', 'b1000000-0000-4000-8000-000000000001', 'verified'),
       ('bbbbbbbb-0000-4000-8000-00000000dc02', 'Dela', 'Cruz', '+63 917 555 0202',
        '2 Divisoria', 'b1000000-0000-4000-8000-000000000001', 'verified');

insert into results (area, what, expected, actual) values
  /*
    Stated on its own: if this stops being 1 the probe below is no longer
    exercising a tie, and would pass for the wrong reason.
  */
  ('duplicates', 'the near miss ties at 1, which is what makes this possible', '1.0000',
     (select round(similarity('dela cruz', 'dela cruz cruz')::numeric, 4)::text)),
  ('duplicates', 'the identical name is returned first', 'dela cruz',
     (select public.owner_match_name(o.first_name, o.last_name)
        from public.find_similar_owners('Dela Cruz', null, 0.45) f
        join public.owners o on o.id = f.owner_id
       limit 1)),
  ('duplicates', 'and it is the one flagged exact', 'true',
     (select f.exact::text
        from public.find_similar_owners('Dela Cruz', null, 0.45) f
       limit 1)),
  -- Ordering, not filtering: the near miss is exactly what staff should see
  -- second, so a rule that dropped it would be a different fault.
  ('duplicates', 'the near miss is still listed', '2',
     (select count(*)::text
        from public.find_similar_owners('Dela Cruz', null, 0.45) f
        join public.owners o on o.id = f.owner_id
       where o.id in ('bbbbbbbb-0000-4000-8000-00000000dc01',
                      'bbbbbbbb-0000-4000-8000-00000000dc02')));

-- ---------------------------------------------------------------------------
-- A permission change and its audit entry commit together
-- ---------------------------------------------------------------------------

/*
  Checklist item 22, for the four writes where a missing entry costs most.

  A permission change and its audit entry used to be two round trips. A
  transient failure of the second left somebody holding an ability with nothing
  anywhere saying who gave it to them -- the worst case an audit trail exists
  to catch -- and, before that was corrected, reported the whole operation as
  failed even though the change had landed, which invited the retry.

  What is proved here is the property the function exists for, in both
  directions: the two land together, and neither lands alone. The second is the
  one no application-level test can reach, because it needs the audit half to
  fail while the write has already happened.
*/
create or replace function pg_temp.role_of(p_profile uuid)
returns text language sql as $$
  select role::text from public.profiles where id = p_profile;
$$;

-- The pair land together: one audit row appears, and the role moves.
select public.set_profile_role_audited(
  '11111111-1111-4111-8111-111111111111', 'veterinary_staff',
  'user.role_changed', 'invariant probe',
  '{"role":"administrator"}'::jsonb, '{"role":"veterinary_staff"}'::jsonb);

insert into results (area, what, expected, actual) values
  ('atomicity', 'the change lands', 'veterinary_staff',
     pg_temp.role_of('11111111-1111-4111-8111-111111111111')),
  ('atomicity', 'and its audit entry lands with it', '1',
     (select count(*)::text from public.audit_events
       where action = 'user.role_changed' and reason = 'invariant probe'));

/*
  Now the half no request can reach: the audit write failing after the row has
  already changed. A cast that raises inside the same statement stands in for
  any fault `record_audit` could hit, and the whole function must come apart --
  otherwise the register holds a permission change that nothing recorded.
*/
insert into results (area, what, expected, actual) values
  ('atomicity', 'a failed audit entry takes the change with it', 'REJECTED',
     pg_temp.accepted(
       $q$select public.set_profile_role_audited(
            '11111111-1111-4111-8111-111111111111', 'field_personnel',
            'user.role_changed', 'invariant probe',
            null, ('{"role":"' || (1 / 0)::text || '"}')::jsonb)$q$)),
  ('atomicity', 'so the role is unchanged by the attempt', 'veterinary_staff',
     pg_temp.role_of('11111111-1111-4111-8111-111111111111'));

/*
  And a row that does not change writes NO entry. An audit trail claiming a
  change that never happened is worse than a gap: a gap is a question, and a
  false entry is an answer.
*/
insert into results (area, what, expected, actual) values
  ('atomicity', 'a profile that does not exist records nothing', '1',
     (select count(*)::text from public.audit_events
       where action = 'user.role_changed' and reason = 'invariant probe'));

select public.set_profile_role_audited(
  '00000000-0000-4000-8000-0000000000ff', 'administrator',
  'user.role_changed', 'invariant probe', null, null);

insert into results (area, what, expected, actual) values
  ('atomicity', 'and still records nothing afterwards', '1',
     (select count(*)::text from public.audit_events
       where action = 'user.role_changed' and reason = 'invariant probe'));

-- ---------------------------------------------------------------------------
-- An archive and its audit entry commit together
-- ---------------------------------------------------------------------------

/*
  The same property as the permission writes, on the writes that stand in for
  deletion. A record vanishing from every search with nothing saying who
  removed it or why is precisely the event somebody would come looking for.

  The interesting probe is the last one. `archive_keeps_households_whole`
  refuses to archive a household with live animals, and it raises INSIDE this
  function -- after `record_audit` would otherwise have run. If the two were
  not one transaction, the trail would carry an entry for an archive the
  database went on to reject.

  These run after the archive probes above, which leave the household live and
  its animal archived.
*/
/*
  Each call is its OWN statement, and the assertions come after it.

  Calling the function inside the same `insert into results` as a
  `select count(*)` that checks its effect does not work: one statement sees
  one snapshot, so the count cannot see a row inserted by a sibling VALUES
  entry. That is a property of the probe, not of the code -- and it is written
  down because the first version of this section failed for exactly that reason
  and looked like the audit entry going missing.

  The animal is left ARCHIVED by the probes further up, which walk a household
  down and back. Restoring it first is the setup this needs and an assertion
  worth having: the restore direction records an entry too.
*/
select public.set_pet_archive_audited(
  'cccccccc-0000-4000-8000-000000000001', false, null,
  'pet.restored', 'restore probe', '{"archivedAt":"archived"}'::jsonb, null);

insert into results (area, what, expected, actual) values
  ('atomicity', 'restoring an animal records its own entry', '1',
     (select count(*)::text from public.audit_events
       where action = 'pet.restored' and reason = 'restore probe'));

select public.set_pet_archive_audited(
  'cccccccc-0000-4000-8000-000000000001', true, 'invariant probe',
  'pet.archived', 'archive probe', null, '{"archivedAt":"archived"}'::jsonb);

insert into results (area, what, expected, actual) values
  ('atomicity', 'archiving an animal records one entry', '1',
     (select count(*)::text from public.audit_events
       where action = 'pet.archived' and reason = 'archive probe'));

/*
  Nothing changed, so nothing is recorded. Archiving twice is not an error
  worth an entry, and an audit trail that logs non-events is one nobody reads.
*/
insert into results (area, what, expected, actual) values
  ('atomicity', 'archiving it again changes nothing', 'unchanged',
     public.set_pet_archive_audited(
       'cccccccc-0000-4000-8000-000000000001', true, 'invariant probe',
       'pet.archived', 'archive probe', null, null));

insert into results (area, what, expected, actual) values
  ('atomicity', 'and records nothing the second time', '1',
     (select count(*)::text from public.audit_events
       where action = 'pet.archived' and reason = 'archive probe'));

/*
  The constraint fires from inside the function. `bbbbbbbb-...dc02` is the
  "Dela Cruz" household inserted for the duplicate probes; give it a live
  animal and archiving it must be refused -- taking the audit entry with it.
*/
insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('cccccccc-0000-4000-8000-0000000000dc', 'bbbbbbbb-0000-4000-8000-00000000dc02',
        'Askal', 'dog', 'female', 'verified');

insert into results (area, what, expected, actual) values
  ('atomicity', 'archiving a household with a live animal is refused', 'REJECTED',
     pg_temp.accepted(
       $q$select public.set_owner_archive_audited(
            'bbbbbbbb-0000-4000-8000-00000000dc02', true, 'invariant probe',
            'owner.archived', 'refused archive probe', null, null)$q$)),
  ('atomicity', 'and no entry survives for the archive it refused', '0',
     (select count(*)::text from public.audit_events
       where reason = 'refused archive probe'));

-- ---------------------------------------------------------------------------
-- Owner changes and their audit entries commit together
-- ---------------------------------------------------------------------------

/*
  Owner create and update used to be ordinary PostgREST writes followed by a
  separate audit RPC. That let a transient audit failure leave the household
  changed with no durable explanation. These probes keep the guarantee close
  to the database: both the ordinary path and the failure path must be true
  regardless of which server action happened to call them.
*/
-- Run audited create calls with an active staff identity.
select set_config('request.jwt.claim.sub', '11111111-1111-4111-8111-111111111111', true);
select public.create_owner_audited(
  'Atomic', null, 'Household', null, null, null, null, 'verified',
  'owner.created', 'owner atomic create probe', null,
  '{"firstName":"Atomic","lastName":"Household"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'creating a household writes its audit entry', '1',
     (select count(*)::text from public.audit_events
       where action = 'owner.created' and reason = 'owner atomic create probe')),
  ('atomicity', 'and the household exists with it', '1',
     (select count(*)::text from public.owners
       where first_name = 'Atomic' and last_name = 'Household'));

/*
  An overlong action violates audit_events.action only when record_audit runs.
  The update therefore happens first, and the rejected RPC must still leave
  the original name intact rather than committing an unexplained edit.
*/
insert into results (area, what, expected, actual) values
  ('atomicity', 'a failed owner audit takes the update with it', 'REJECTED',
     pg_temp.accepted(
       $q$select public.update_owner_audited(
            (select id from public.owners where first_name = 'Atomic' and last_name = 'Household'),
            1, 'Changed', null, 'Household', null, null, null, null,
            repeat('x', 81), 'owner failed audit probe',
            '{"firstName":"Atomic"}'::jsonb,
            '{"firstName":"Changed"}'::jsonb)$q$)),
  ('atomicity', 'so the household remains unchanged after the failed update', 'Atomic',
     (select first_name from public.owners
       where first_name = 'Atomic' and last_name = 'Household')),
  ('atomicity', 'and no owner audit entry survives the failed update', '0',
     (select count(*)::text from public.audit_events
       where reason = 'owner failed audit probe'));

-- ---------------------------------------------------------------------------
-- Pet changes and their audit entries commit together
-- ---------------------------------------------------------------------------

/*
  The pet path has the same necessary property as the household path above:
  either a registered animal and its explanation are both durable, or neither
  is. Use the atomic household so the foreign key remains a real constraint in
  this probe instead of relying on a synthetic fixture id.
*/
select public.create_pet_audited(
  (select id from public.owners where first_name = 'Atomic' and last_name = 'Household'),
  'Atomic Pet', 'dog', null, 'unknown', null, null, null, 'verified',
  'pet.created', 'pet atomic create probe', null,
  '{"name":"Atomic Pet","species":"dog"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'creating an animal writes its audit entry', '1',
     (select count(*)::text from public.audit_events
       where action = 'pet.created' and reason = 'pet atomic create probe')),
  ('atomicity', 'and the animal exists with it', '1',
     (select count(*)::text from public.pets where name = 'Atomic Pet'));

/*
  This constraint failure happens only after the UPDATE has matched its version.
  The rejected call must therefore leave the original name and no audit event.
*/
insert into results (area, what, expected, actual) values
  ('atomicity', 'a failed pet audit takes the update with it', 'REJECTED',
     pg_temp.accepted(
       $q$select public.update_pet_audited(
            (select id from public.pets where name = 'Atomic Pet'),
            1,
            (select id from public.owners where first_name = 'Atomic' and last_name = 'Household'),
            'Changed Atomic Pet', 'dog', null, 'unknown', null, null, null,
            repeat('x', 81), 'pet failed audit probe',
            '{"name":"Atomic Pet"}'::jsonb,
            '{"name":"Changed Atomic Pet"}'::jsonb)$q$)),
  ('atomicity', 'so the animal remains unchanged after the failed update', 'Atomic Pet',
     (select name from public.pets where name = 'Atomic Pet')),
  ('atomicity', 'and no pet audit entry survives the failed update', '0',
     (select count(*)::text from public.audit_events
       where reason = 'pet failed audit probe'));

-- ---------------------------------------------------------------------------
-- Tag lifecycle changes and their audit entries commit together
-- ---------------------------------------------------------------------------

/*
  A tag's state is an operational safety fact: an issued tag must not become
  active, replaced, or revoked without the corresponding explanation. Exercise
  every lifecycle operation with an audit failure after its data write, then
  prove the tag stayed in its prior state. The successful path between each
  failure supplies the state required by the following operation.
*/
select public.issue_nfc_tag_audited(
  (select id from public.pets where name = 'Atomic Pet'),
  repeat('c', 64), 'tag.issued', 'tag atomic issue probe', null,
  '{"status":"issued"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'issuing a tag writes its audit entry', '1',
     (select count(*)::text from public.audit_events where reason = 'tag atomic issue probe')),
  ('atomicity', 'and the issued tag exists with it', '1',
     (select count(*)::text from public.nfc_tags where token_hash = repeat('c', 64) and status = 'issued')),
  ('atomicity', 'a failed tag issue audit creates no tag', 'REJECTED',
     pg_temp.accepted(
       $q$select public.issue_nfc_tag_audited(
            (select id from public.pets where name = 'Atomic Pet'), repeat('d', 64),
            repeat('x', 81), 'tag failed issue probe', null, null)$q$)),
  ('atomicity', 'and no tag survives the failed issue audit', '0',
     (select count(*)::text from public.nfc_tags where token_hash = repeat('d', 64))),
  ('atomicity', 'a failed verification audit leaves the tag issued', 'REJECTED',
     pg_temp.accepted(
       $q$select public.verify_nfc_tag_audited(
            (select id from public.nfc_tags where token_hash = repeat('c', 64)),
            repeat('x', 81), 'tag failed verify probe', null, null)$q$)),
  ('atomicity', 'and the failed verification did not activate it', 'issued',
     (select status::text from public.nfc_tags where token_hash = repeat('c', 64)));

select public.verify_nfc_tag_audited(
  (select id from public.nfc_tags where token_hash = repeat('c', 64)),
  'tag.verified', 'tag atomic verify probe',
  '{"status":"issued"}'::jsonb, '{"status":"active"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'verifying a tag writes its audit entry', '1',
     (select count(*)::text from public.audit_events where reason = 'tag atomic verify probe')),
  ('atomicity', 'a failed replacement audit leaves the old tag active', 'REJECTED',
     pg_temp.accepted(
       $q$select public.replace_nfc_tag_audited(
            (select id from public.nfc_tags where token_hash = repeat('c', 64)), repeat('e', 64),
            'tag replacement probe', repeat('x', 81), 'tag failed replacement probe', null, null)$q$)),
  ('atomicity', 'and creates no replacement after the failed audit', '0',
     (select count(*)::text from public.nfc_tags where token_hash = repeat('e', 64))),
  ('atomicity', 'and the old tag remains active', 'active',
     (select status::text from public.nfc_tags where token_hash = repeat('c', 64)));

select public.replace_nfc_tag_audited(
  (select id from public.nfc_tags where token_hash = repeat('c', 64)), repeat('e', 64),
  'tag replacement probe', 'tag.replaced', 'tag atomic replacement probe',
  '{"status":"active"}'::jsonb, '{"status":"replaced","replacement":"issued"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'replacing a tag writes its audit entry', '1',
     (select count(*)::text from public.audit_events where reason = 'tag atomic replacement probe')),
  ('atomicity', 'a failed deactivation audit leaves the replacement issued', 'REJECTED',
     pg_temp.accepted(
       $q$select public.deactivate_nfc_tag_audited(
            (select id from public.nfc_tags where token_hash = repeat('e', 64)),
            'tag deactivation probe', repeat('x', 81), 'tag failed deactivation probe', null, null)$q$)),
  ('atomicity', 'and the failed deactivation did not revoke it', 'issued',
     (select status::text from public.nfc_tags where token_hash = repeat('e', 64)));

select public.deactivate_nfc_tag_audited(
  (select id from public.nfc_tags where token_hash = repeat('e', 64)),
  'tag deactivation probe', 'tag.deactivated', 'tag atomic deactivation probe',
  '{"status":"issued"}'::jsonb, '{"status":"revoked"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'deactivating a tag writes its audit entry', '1',
     (select count(*)::text from public.audit_events where reason = 'tag atomic deactivation probe'));

-- ---------------------------------------------------------------------------
-- Photo path changes and their audit entries commit together
-- ---------------------------------------------------------------------------

/*
  Storage bytes are intentionally outside this transaction, but the pointer
  that makes those bytes reachable is not. If recording the change fails, the
  old pointer must remain so the route can safely discard its new orphaned
  object without losing the prior photograph.
*/
insert into storage.objects (bucket_id, name, user_metadata) values
  ('pet-photos', '0123456789abcdef0123456789abcdef.jpeg',
   '{"sanitizedUploader":"11111111-1111-4111-8111-111111111111"}'),
  ('pet-photos', 'fedcba9876543210fedcba9876543210.jpeg',
   '{"sanitizedUploader":"11111111-1111-4111-8111-111111111111"}');

select public.set_pet_photo_path_audited(
  (select id from public.pets where name = 'Atomic Pet'), '0123456789abcdef0123456789abcdef.jpeg',
  'pet.updated', 'photo atomic update probe', null,
  '{"photoPath":"0123456789abcdef0123456789abcdef.jpeg"}'::jsonb
);

insert into results (area, what, expected, actual) values
  ('atomicity', 'setting a photo path writes its audit entry', '1',
     (select count(*)::text from public.audit_events where reason = 'photo atomic update probe')),
  ('atomicity', 'and the photo path changes with it', '0123456789abcdef0123456789abcdef.jpeg',
     (select photo_path from public.pets where name = 'Atomic Pet')),
  ('atomicity', 'a failed photo audit takes the pointer update with it', 'REJECTED',
     pg_temp.accepted(
       $q$select public.set_pet_photo_path_audited(
            (select id from public.pets where name = 'Atomic Pet'), 'fedcba9876543210fedcba9876543210.jpeg',
            repeat('x', 81), 'photo failed audit probe',
            '{"photoPath":"0123456789abcdef0123456789abcdef.jpeg"}'::jsonb,
            '{"photoPath":"fedcba9876543210fedcba9876543210.jpeg"}'::jsonb)$q$)),
  ('atomicity', 'so the prior photo path remains reachable', '0123456789abcdef0123456789abcdef.jpeg',
     (select photo_path from public.pets where name = 'Atomic Pet')),
  ('atomicity', 'and no photo audit entry survives the failed update', '0',
     (select count(*)::text from public.audit_events where reason = 'photo failed audit probe'));

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

\echo ''
\echo '=== Schema invariants ==='
select
  case when passed then ' ok ' else 'FAIL' end as result,
  area, what, expected, actual
from results
order by id;

\echo ''
select
  count(*) filter (where passed)     as passed,
  count(*) filter (where not passed) as failed,
  count(*)                           as total
from results;

do $$
declare
  n_total  int;
  n_failed int;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;

  if n_total < 20 then
    raise exception 'only % probes ran; the invariant suite is not being exercised', n_total;
  end if;

  if n_failed > 0 then
    raise exception '% of % schema invariants FAILED — see the table above', n_failed, n_total;
  end if;

  raise notice 'All % schema invariants hold.', n_total;
end $$;

rollback;
