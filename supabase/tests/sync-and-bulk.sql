-- ===========================================================================
-- Offline sync, bulk coordinate reads, and photo storage.
--
-- The RLS matrix proves the POLICIES refuse what they should. This proves the
-- three functions that sit above them do too — and one thing no policy can
-- express: that replaying a queued operation creates nothing the second time.
--
-- Runs inside one transaction and rolls back, so it is repeatable and leaves
-- nothing behind. Same two-kinds-of-refusal discipline as the matrix: a hidden
-- row is measured as a COUNT, a forbidden call as a caught ERROR, and the two
-- are never assumed to imply each other.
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
  ('11111111-1111-4111-8111-111111111111'::uuid, 'admin@sync.local'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@sync.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@sync.local'),
  ('44444444-4444-4444-8444-444444444444'::uuid, 'gone@sync.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('11111111-1111-4111-8111-111111111111', 'Ana Reyes',      'administrator',    true,  null),
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos',      'veterinary_staff', true,  null),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',       'field_personnel',  true,  null),
  ('44444444-4444-4444-8444-444444444444', 'Former Officer', 'administrator',    false, now());

-- An existing household with a point on file, inside the Cagayan de Oro
-- viewport the bounds probes below use.
insert into public.owners (id, first_name, last_name, barangay_id, registration_status,
                           household_location, location_accuracy_m, location_source,
                           location_consent_at)
values (
  'bbbbbbbb-0000-4000-8000-000000000001',
  'Carmela', 'Aquino',
  'b1000000-0000-4000-8000-000000000001', 'verified',
  public.make_household_point(124.6412, 8.4761), 8, 'device_gps', now()
);

-- ---------------------------------------------------------------------------
-- Probes
-- ---------------------------------------------------------------------------

create temporary table results (
  id       serial primary key,
  persona  text not null,
  what     text not null,
  expected text not null,
  actual   text not null,
  passed   boolean generated always as (expected = actual) stored
) on commit drop;

/*
  Apply one queued operation as a persona and report the outcome status.

  SECURITY INVOKER, and it must stay that way. A definer helper would run as
  the owner and bypass every policy `apply_sync_operation` is supposed to be
  subject to, reporting a clean matrix for a database with no protection.
*/
create or replace function pg_temp.sync_apply(
  p_uid uuid, p_op uuid, p_entity public.sync_entity, p_payload jsonb,
  p_owner uuid default null, p_owner_op uuid default null
)
returns text
language plpgsql
as $$
declare
  v_status text;
  v_id     uuid;
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select status, entity_id into v_status, v_id
    from public.apply_sync_operation(p_op, p_entity, p_payload, now(), p_owner, p_owner_op);
  execute 'reset role';
  -- The id travels with the status: an idempotency probe that only compared
  -- statuses would pass while the replay returned a DIFFERENT record.
  return coalesce(v_status, 'NOTHING') || case when v_id is null then '' else ' ' || v_id::text end;
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

/** Count rows a persona gets back from a set-returning function. */
create or replace function pg_temp.rows_from(p_uid uuid, p_sql text)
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
  return 'RAISED ' || sqlstate;
end $$;

/** The same, for a caller carrying no credential at all. */
create or replace function pg_temp.rows_from_anon(p_sql text)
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

/**
 * Resolve a scanned tag token as a persona, reporting the outcome and whether
 * the recorded row named a pet. A token, not its digest: since migration 049
 * the digest is not something an account can present.
 *
 * The two travel together because they are the pair that matters: `known` is
 * only an entitlement if the row carries the pet id, and a probe comparing
 * only the word would pass against a resolver that recorded nothing usable —
 * or against one that named a pet on an outcome that must not.
 */
create or replace function pg_temp.scan(p_uid uuid, p_token text)
returns text
language plpgsql
as $$
declare
  v_result text;
  v_pet    uuid;
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select r.result::text, r.pet_id into v_result, v_pet from public.resolve_scan_token(p_token) r;
  execute 'reset role';
  return coalesce(v_result, 'NOTHING')
         || case when v_pet is null then ' anonymous' else ' petnamed' end;
exception when others then
  execute 'reset role';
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

\set admin '''11111111-1111-4111-8111-111111111111'''
\set vet   '''22222222-2222-4222-8222-222222222222'''
\set field '''33333333-3333-4333-8333-333333333333'''
\set gone  '''44444444-4444-4444-8444-444444444444'''
\set owner '''bbbbbbbb-0000-4000-8000-000000000001'''

\set op_owner  '''0a000000-0000-4000-8000-000000000001'''
\set op_pet    '''0a000000-0000-4000-8000-000000000002'''
\set op_loc    '''0a000000-0000-4000-8000-000000000003'''
\set op_loc2   '''0a000000-0000-4000-8000-000000000004'''
\set op_loc3   '''0a000000-0000-4000-8000-000000000005'''
\set op_gone   '''0a000000-0000-4000-8000-000000000006'''

-- === A household registered in the field ===================================
--
-- Each `insert into results` below is its own statement, and that is not
-- formatting. A probe that COUNTS what an earlier value-expression in the same
-- INSERT created reads the snapshot taken when that statement began, so it
-- sees nothing and reports a failure that is entirely the test's own. This
-- suite's first draft did exactly that, in three places.

create temporary table sync_first (outcome text) on commit drop;

insert into sync_first
select pg_temp.sync_apply(:field, :op_owner, 'owner_draft',
  '{"firstName":"Bea","lastName":"Lim","barangayId":"b1000000-0000-4000-8000-000000000001","registrationStatus":"draft"}'::jsonb);

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'queue a household registration', 'applied',
     split_part((select outcome from sync_first), ' ', 1));

/*
  The guarantee the whole design turns on.

  Replaying an operation id must create NOTHING and answer with the record the
  first attempt produced. Comparing only the statuses would pass while the
  replay quietly registered a second household and returned a different id, so
  this compares the whole "status id" string against the first outcome, with
  only the word itself normalised.
*/
insert into results (persona, what, expected, actual)
select
  'field_personnel',
  'replaying it returns the SAME record',
  (select outcome from sync_first),
  replace(
    pg_temp.sync_apply(:field, :op_owner, 'owner_draft',
      '{"firstName":"Bea","lastName":"Lim","barangayId":"b1000000-0000-4000-8000-000000000001"}'::jsonb),
    'duplicate', 'applied');

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'the replay says duplicate, not applied', 'duplicate', split_part(
     pg_temp.sync_apply(:field, :op_owner, 'owner_draft', '{"firstName":"Bea","lastName":"Lim"}'::jsonb),
     ' ', 1));

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'and only ONE household exists', '1',
     (select count(*)::text from public.owners where last_name = 'Lim')),
  /*
    A queued capture is VERIFIED whatever the payload says (migration 044:
    every record is verified on save). The payload above asks for `draft`
    precisely so that this probe proves a phone still cannot choose its own
    status — the server decides, in either direction.
  */
  ('field_personnel', 'a queued capture cannot choose its own status', 'verified',
     (select registration_status::text from public.owners where last_name = 'Lim'));

-- === An animal captured before its household had a server id ===============

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'queue an animal against the queued household', 'applied', split_part(
     pg_temp.sync_apply(:field, :op_pet, 'pet_draft',
       '{"name":"Bantay","species":"dog","sex":"male"}'::jsonb, null, :op_owner),
     ' ', 1)),
  ('field_personnel', 'an animal naming an operation that never arrived', 'rejected', split_part(
     pg_temp.sync_apply(:field, '0a000000-0000-4000-8000-0000000000ff', 'pet_draft',
       '{"name":"Ghost","species":"cat","sex":"unknown"}'::jsonb,
       null, '0a000000-0000-4000-8000-0000000000fe'),
     ' ', 1));

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'the animal is linked to that household', '1',
     (select count(*)::text
        from public.pets p join public.owners o on o.id = p.owner_id
       where p.name = 'Bantay' and o.last_name = 'Lim'));

-- === Attaching a point in the field ========================================
--
-- The rule the web action cannot express: a household being REGISTERED in the
-- field has no animals yet, so there is nothing to scan, and the person
-- recording the point is standing at the door having just created the record.

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'a point on a household they just registered', 'applied', split_part(
     pg_temp.sync_apply(:field, :op_loc, 'household_location',
       '{"longitude":124.6412,"latitude":8.4761,"accuracyM":9,"source":"device_gps"}'::jsonb,
       null, :op_owner),
     ' ', 1)),
  /*
    The same person, the same capability, a household they did NOT register and
    have not scanned. Refused — otherwise one field capture would become a
    licence to pin any address in the register.
  */
  ('field_personnel', 'a point on someone ELSE''S household', 'rejected', split_part(
     pg_temp.sync_apply(:field, :op_loc2, 'household_location',
       '{"longitude":124.65,"latitude":8.48,"accuracyM":9,"source":"device_gps"}'::jsonb,
       :owner, null),
     ' ', 1)),
  ('administrator', 'a point on an existing household', 'applied', split_part(
     pg_temp.sync_apply(:admin, :op_loc3, 'household_location',
       '{"longitude":124.65,"latitude":8.48,"accuracyM":4,"source":"manual_pin"}'::jsonb,
       :owner, null),
     ' ', 1)),
  /*
    Consent is stamped from the capture time, not from when the queue drained.
    `sync_apply` passes now() as the capture time, so this only proves the
    column was written at all — the field-vs-drain distinction is covered by
    api-sync.spec, which controls the clock.
  */
  ('administrator', 'the capture recorded consent', '1',
     (select count(*)::text from public.owners
       where id = 'bbbbbbbb-0000-4000-8000-000000000001'
         and location_consent_at is not null
         and location_verified_at is null));

-- === A deactivated account =================================================
--
-- The case most easily missed: the profile row still exists and the credential
-- may still be valid. Every policy hangs off is_active_staff().

insert into results (persona, what, expected, actual) values
  ('deactivated', 'queue a household registration', 'RAISED', split_part(
     pg_temp.sync_apply(:gone, :op_gone, 'owner_draft',
       '{"firstName":"Should","lastName":"NotExist"}'::jsonb),
     ' ', 1)),
  ('deactivated', 'and nothing was created', '0',
     (select count(*)::text from public.owners where last_name = 'NotExist'));

-- === The city-wide map =====================================================
--
-- `households_in_bounds` asks for the CAPABILITY, not can_view_exact_location.
-- The scan branch of that helper entitles field personnel to ONE household;
-- letting it open a city-wide map would convert a single scan into a browsable
-- directory of every registered address.

--
-- Counted for ONE known household rather than for the whole viewport. The seed
-- data puts other points in Cagayan de Oro, so a total would be a number that
-- moves whenever the seed does — and a probe nobody can predict is a probe
-- somebody eventually just updates to whatever it printed.

insert into results (persona, what, expected, actual) values
  ('administrator', 'map points inside the viewport', '1', pg_temp.rows_from(:admin,
     $q$select 1 from public.households_in_bounds(124.5, 8.4, 124.8, 8.6)
         where owner_id = 'bbbbbbbb-0000-4000-8000-000000000001'$q$)),
  ('administrator', 'map points in a viewport elsewhere', '0', pg_temp.rows_from(:admin,
     'select 1 from public.households_in_bounds(1.0, 1.0, 2.0, 2.0)')),
  ('veterinary_staff', 'map points inside the viewport', '1', pg_temp.rows_from(:vet,
     $q$select 1 from public.households_in_bounds(124.5, 8.4, 124.8, 8.6)
         where owner_id = 'bbbbbbbb-0000-4000-8000-000000000001'$q$)),
  -- Zero rows, not an error: the function refuses by returning nothing, so a
  -- probe that only watched for an exception would pass against a leak.
  ('field_personnel', 'map points inside the viewport', '0', pg_temp.rows_from(:field,
     'select 1 from public.households_in_bounds(124.5, 8.4, 124.8, 8.6)')),
  ('deactivated', 'map points inside the viewport', '0', pg_temp.rows_from(:gone,
     'select 1 from public.households_in_bounds(124.5, 8.4, 124.8, 8.6)')),
  -- Anon is stopped at the GRANT layer, before the function body runs at all.
  ('anon', 'map points inside the viewport', 'RAISED 42501', pg_temp.rows_from_anon(
     'select 1 from public.households_in_bounds(124.5, 8.4, 124.8, 8.6)'));

-- === The CSV export ========================================================
--
-- Veterinary staff hold view_exact_location AND view_aggregate_map but NOT
-- export_reports, which makes them the probe that tells the two bulk functions
-- apart: the same person may see the map and may not export it.

insert into results (persona, what, expected, actual) values
  ('administrator', 'export every point', '1', pg_temp.rows_from(:admin,
     $q$select 1 from public.household_points_for_export()
         where owner_id = 'bbbbbbbb-0000-4000-8000-000000000001'$q$)),
  ('veterinary_staff', 'export every point', '0', pg_temp.rows_from(:vet,
     'select 1 from public.household_points_for_export()')),
  ('field_personnel', 'export every point', '0', pg_temp.rows_from(:field,
     'select 1 from public.household_points_for_export()')),
  ('anon', 'export every point', 'RAISED 42501', pg_temp.rows_from_anon(
     'select 1 from public.household_points_for_export()'));

-- === A bulk read is recorded, and never the coordinates ====================

insert into results (persona, what, expected, actual) values
  -- Two, because the administrator ran two viewports above and BOTH were
  -- recorded — including the one that returned nothing. A read that found no
  -- households is still somebody asking where every household is.
  ('audit', 'both bulk map reads were logged', '2',
     (select count(*)::text from public.audit_events
       where action = 'location.bulk_viewed'
         and actor_id = '11111111-1111-4111-8111-111111111111')),
  -- Two for field personnel as well: one refused map read and one refused
  -- export. Refusals are the entries most worth having — a pattern of them is
  -- what an attempt to browse the register looks like from the server side.
  ('audit', 'refused bulk reads were logged too', '2',
     (select count(*)::text from public.audit_events
       where action = 'location.bulk_view_refused'
         and actor_id = '33333333-3333-4333-8333-333333333333'
         and after_data is null)),
  /*
    The trail records that a bulk read happened and how much it returned, never
    the values. An audit table that quotes what it is guarding becomes a second
    permanent copy of it, readable by anybody holding the weaker view_audit_log.

    Matched as a whole number, not a substring. A map read records the
    viewport it asked about, by design, and a real viewport edge such as
    8.47618875980065 contains "8.4761" — which failed this probe on a local
    database somebody had simply panned the map on. The household's own
    latitude serialises as exactly 8.4761, so a leak still matches.
  */
  ('audit', 'no coordinate reached the trail', '0',
     (select count(*)::text from public.audit_events
       where coalesce(after_data::text, '') || coalesce(before_data::text, '')
             ~ '(^|[^0-9.])8\.4761([^0-9]|$)'));

-- === Resolving a tag, and who may write a scan =============================
--
-- `scan_events` rows are what `can_view_exact_location` reads to decide
-- whether field personnel may see a household's address. So the question these
-- probes ask is not "does resolution work" but "can anybody write a row that
-- says it did".

insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('cccccccc-0000-4000-8000-000000000001',
        'bbbbbbbb-0000-4000-8000-000000000001',
        'Bantay', 'dog', 'male', 'verified');

-- `nfc_tags_active_is_verified` and `nfc_tags_revocation_coherent` both apply:
-- an active tag must have been verified, and a revoked one must say when and
-- why. Neither is incidental — a tag nobody checked and a revocation nobody
-- explained are the two states this register must not hold.
insert into public.nfc_tags (pet_id, token_hash, status, verified_at,
                             revoked_at, revoked_reason)
values ('cccccccc-0000-4000-8000-000000000001',
        encode(sha256(convert_to('tok-a', 'UTF8')), 'hex'), 'active', now(), null, null),
       ('cccccccc-0000-4000-8000-000000000001',
        encode(sha256(convert_to('tok-b', 'UTF8')), 'hex'), 'revoked', now(), now(), 'Collar lost during a barangay visit.');

/*
  An ARCHIVED animal wearing an active tag.

  The fourth branch of the resolution rule, and the one most easily written as
  `inactive` — the tag genuinely is still active, so the obvious reading is
  that the tag is fine and the pet is gone.

  It must answer `unknown` and name nothing. `inactive` NAMES a pet, and naming
  an archived one tells whoever is holding the collar that a withdrawn record
  still exists — which is what archiving is for. `pets_archive_coherent`
  requires the reason alongside the timestamp.
*/
insert into public.pets (id, owner_id, name, species, sex, registration_status,
                         archived_at, archive_reason)
values ('cccccccc-0000-4000-8000-000000000002',
        'bbbbbbbb-0000-4000-8000-000000000001',
        'Muning', 'cat', 'female', 'verified',
        now(), 'Owner moved out of the city.');

insert into public.nfc_tags (pet_id, token_hash, status, verified_at)
values ('cccccccc-0000-4000-8000-000000000002', encode(sha256(convert_to('tok-c', 'UTF8')), 'hex'), 'active', now());

insert into results (persona, what, expected, actual) values
  /*
    The row this refusal protects.

    An INSERT policy here is the obvious fix for "the application cannot record
    scans", and it is the wrong one: the app talks to PostgREST as the
    signed-in user, so a policy permissive enough for the resolver is
    permissive enough for a phone to post itself a `known` scan naming any pet
    in the register — and collect that household's address an instant later.
  */
  ('field_personnel', 'write a scan_event directly', 'DENIED', pg_temp.write_allowed(:field,
     $q$insert into public.scan_events (pet_id, actor_id, result, source)
        values ('cccccccc-0000-4000-8000-000000000001',
                '33333333-3333-4333-8333-333333333333', 'known', 'online')$q$)),
  ('administrator', 'write a scan_event directly', 'DENIED', pg_temp.write_allowed(:admin,
     $q$insert into public.scan_events (pet_id, actor_id, result, source)
        values ('cccccccc-0000-4000-8000-000000000001',
                '11111111-1111-4111-8111-111111111111', 'known', 'online')$q$)),
  /*
    The one write path a client CAN drive refuses to name a pet. Passing
    'known' is rejected by the function itself, not merely ignored, so the
    refusal is visible rather than silent.
  */
  ('field_personnel', 'claim a KNOWN scan through the refusal path', 'DENIED',
     pg_temp.write_allowed(:field, $q$select public.record_scan_refusal('known')$q$)),
  ('field_personnel', 'record a malformed scan', 'ALLOWED',
     pg_temp.write_allowed(:field, $q$select public.record_scan_refusal('malformed')$q$));

insert into results (persona, what, expected, actual) values
  ('field_personnel', 'resolve an active tag', 'known petnamed',
     pg_temp.scan(:field, 'tok-a')),
  ('field_personnel', 'resolve a revoked tag', 'inactive petnamed',
     pg_temp.scan(:field, 'tok-b')),
  ('field_personnel', 'resolve a token nothing matches', 'unknown anonymous',
     pg_temp.scan(:field, 'tok-nobody')),
  /*
    The branch the TypeScript mirror of this rule is unit-tested on, probed
    here against the function that actually runs. `unknown`, not `inactive`,
    and `anonymous`, not `petnamed` — either half wrong discloses an archived
    animal to somebody holding its old collar.
  */
  ('field_personnel', 'resolve an active tag on an archived animal', 'unknown anonymous',
     pg_temp.scan(:field, 'tok-c')),
  /*
    A deactivated account resolves nothing. The profile row still exists and
    the credential may still be valid, which is exactly why this is the case
    worth recording rather than the case worth ignoring.
  */
  ('deactivated', 'resolve an active tag', 'unauthorized anonymous',
     pg_temp.scan(:gone, 'tok-a'));

/*
  The case the earlier location probes could not cover, because they run
  before ANY scan exists: field personnel, having just earned exact-location
  access for THIS household by scanning Bantay above, attaching a point to
  it — an EXISTING, VERIFIED household, which `field_personnel` holds no
  capability over at all.

  This is the exact combination that was broken. `apply_sync_operation`'s own
  entitlement check (`can_view_exact_location`) passed, and then the UPDATE it
  ran was refused anyway by `owners_update` — a policy written for AMENDING a
  record wholesale, gated on `edit_verified_records` or the row still being
  draft or pending, with no branch at all for a scan-earned entitlement. The
  earlier "administrator... applied" probe could not catch it: an
  administrator satisfies `owners_update` through `edit_verified_records`
  regardless, so the same defect passed that probe silently. Only a
  FIELD-PERSONNEL, EXISTING-household, EARNED-BY-SCAN case exercises the path
  that was actually missing.
*/
insert into results (persona, what, expected, actual) values
  ('field_personnel', 'a point on an existing VERIFIED household, earned by scanning it',
     'applied', split_part(
     pg_temp.sync_apply(:field, '0a000000-0000-4000-8000-0000000000fd', 'household_location',
       '{"longitude":124.6472,"latitude":8.4822,"accuracyM":12,"source":"device_gps"}'::jsonb,
       'bbbbbbbb-0000-4000-8000-000000000001', null),
     ' ', 1));

-- A later statement: these count rows the resolutions above wrote.
insert into results (persona, what, expected, actual) values
  ('audit', 'every resolution was recorded', '5',
     (select count(*)::text from public.scan_events
       where actor_id in ('33333333-3333-4333-8333-333333333333',
                          '44444444-4444-4444-8444-444444444444')
         and result in ('known', 'inactive', 'unknown', 'unauthorized'))),
  /*
    Only the outcomes that genuinely found a tag name a pet. `unknown` must not
    — naming one would say "a record exists here" to somebody holding a token
    that matched nothing, and it is the pet-bearing row that grants access.
  */
  ('audit', 'no unknown or unauthorized row names a pet', '0',
     (select count(*)::text from public.scan_events
       where result in ('unknown', 'unauthorized', 'malformed', 'rate_limited')
         and pet_id is not null));

-- === Photo storage =========================================================
--
-- The bucket is private, and the policies decide. A photograph is gated more
-- weakly than a household point on purpose — it is how an animal is identified
-- when its collar is gone — and that is safe only because the coordinates are
-- stripped from the bytes before they are stored.

insert into results (persona, what, expected, actual) values
  ('bucket', 'pet-photos is private', 'false',
     (select public::text from storage.buckets where id = 'pet-photos')),
  ('administrator', 'store a photograph', 'ALLOWED', pg_temp.write_allowed(:admin,
     $q$insert into storage.objects (bucket_id, name, owner)
        values ('pet-photos', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpeg',
                '11111111-1111-4111-8111-111111111111')$q$)),
  /*
    Field personnel may LOOK at photographs and may not replace them. They
    capture through the sync queue instead, where a photo lands as a draft for
    somebody holding edit_verified_records to review.
  */
  ('field_personnel', 'store a photograph', 'DENIED', pg_temp.write_allowed(:field,
     $q$insert into storage.objects (bucket_id, name, owner)
        values ('pet-photos', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jpeg',
                '33333333-3333-4333-8333-333333333333')$q$)),
  ('deactivated', 'read a stored photograph', '0', pg_temp.rows_from(:gone,
     $q$select 1 from storage.objects where bucket_id = 'pet-photos'$q$));

/*
  A separate statement, for the snapshot reason given above: the object this
  probe reads was created by the statement before this one.

  Scoped to THAT object by name, not counted across the bucket. The count was
  `'1'`, which meant this passed only against a bucket holding nothing else —
  and the end-to-end suite stores a photograph and leaves it there, so the
  probe began reporting 2 and reading as a policy failure. Naming the object
  is also the better assertion: a bucket-wide count of one is equally satisfied
  by somebody else's photograph and a store that silently did nothing.
*/
insert into results (persona, what, expected, actual) values
  ('field_personnel', 'read the photograph just stored', '1', pg_temp.rows_from(:field,
     $q$select 1 from storage.objects
         where bucket_id = 'pet-photos'
           and name = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpeg'$q$));

/*
  Deletion is NOT probed by attempting one, and the reason is worth recording.

  `storage.protect_delete()` refuses every direct DELETE against
  storage.objects — "Use the Storage API instead" — for anybody, whatever the
  policies say. So a delete attempt from here is refused by that trigger and
  never reaches `pet_photos_delete` at all.

  This suite's first draft did attempt one, and the result was worse than
  useless: field personnel came back DENIED, which looked like the policy
  working, and the administrator came back DENIED too, which is what exposed
  it. A probe that passes for the wrong reason is worse than no probe, because
  it is counted as coverage.

  What is checked instead is that the policy exists and names the capability it
  is supposed to require. Whether it actually refuses is exercised through the
  Storage API by photos.spec, which is the only path the application uses.
*/
insert into results (persona, what, expected, actual) values
  ('bucket', 'delete needs edit_verified_records', '1',
     (select count(*)::text from pg_policies
       where schemaname = 'storage' and tablename = 'objects'
         and policyname = 'pet_photos_delete'
         and cmd = 'DELETE'
         and qual like '%edit_verified_records%'
         and qual like '%pet-photos%')),
  ('bucket', 'direct SQL deletion is blocked outright', '1',
     (select count(*)::text from pg_trigger
       where tgrelid = 'storage.objects'::regclass
         and not tgisinternal
         and tgfoid = 'storage.protect_delete'::regproc));

/*
  No UPDATE policy on pet-photos, and its absence is load-bearing.

  A replacement is a delete plus an insert under a NEW unguessable id. If an
  update policy were ever added, a photo id somebody noted down would keep
  resolving after the photograph was replaced — returning a different animal to
  whoever held the old id.
*/
insert into results (persona, what, expected, actual) values
  ('bucket', 'no UPDATE policy exists on pet-photos', '0',
     (select count(*)::text from pg_policies
       where schemaname = 'storage' and tablename = 'objects'
         and cmd = 'UPDATE' and qual like '%pet-photos%'));

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

\echo ''
\echo '=== sync, bulk coordinate reads and photo storage ==='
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

  if n_total < 40 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;

  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;

  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
