-- ===========================================================================
-- Calling the database directly instead of through the app (migration 049).
--
-- Proves, as each persona, that an account cannot:
--   * make itself an administrator, or switch a deactivated account back on,
--     by updating its own profile row — while a user administrator still can
--     change somebody else's role;
--   * use a tag digest read out of `nfc_tags` as if it were a scan: the
--     digest-taking resolver is closed to accounts, a digest presented as a
--     token resolves to nothing and earns no location access, and a real
--     token still does;
--   * overwrite a household's location by claiming `p_already_entitled`,
--     directly or through a forged sync ledger row — while the household's own
--     registrant can still give it its first point, even after a late sync;
--   * pose as a household's registrant by editing `created_by`, or move its
--     point with a plain UPDATE.
--
-- One transaction, rolled back. Forbidden calls are caught errors, read as
-- their SQLSTATE.
-- ===========================================================================

begin;

set local client_min_messages = warning;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       email, 'x', now(), now(), now()
from (values
  ('11111111-1111-4111-8111-111111111111'::uuid, 'admin@bypass.local'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@bypass.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@bypass.local'),
  ('44444444-4444-4444-8444-444444444444'::uuid, 'gone@bypass.local'),
  ('55555555-5555-4555-8555-555555555555'::uuid, 'other@bypass.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('11111111-1111-4111-8111-111111111111', 'Ana Reyes',      'administrator',    true,  null),
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos',      'veterinary_staff', true,  null),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',       'field_personnel',  true,  null),
  ('44444444-4444-4444-8444-444444444444', 'Former Officer', 'field_personnel',  false, now()),
  ('55555555-5555-4555-8555-555555555555', 'Lito Ramos',     'field_personnel',  true,  null);

-- One household nobody here registered, with a point on file and a tagged dog.
insert into public.owners (id, first_name, last_name, barangay_id, registration_status,
                           household_location, location_accuracy_m, location_source,
                           location_consent_at)
values ('bbbbbbbb-0000-4000-8000-000000000001', 'Carmela', 'Aquino',
        'b1000000-0000-4000-8000-000000000001', 'verified',
        public.make_household_point(124.6412, 8.4761), 8, 'device_gps', now());

insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('cccccccc-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
        'Bantay', 'dog', 'male', 'verified');

insert into public.nfc_tags (pet_id, token_hash, status, verified_at)
values ('cccccccc-0000-4000-8000-000000000001',
        encode(sha256(convert_to('tok-bantay', 'UTF8')), 'hex'), 'active', now());

-- Two households the field officer registered, neither with a point yet: one
-- just now, one two days ago (its location still waiting in a phone's queue).
insert into public.owners (id, first_name, last_name, barangay_id, registration_status,
                           created_by, created_at)
values ('bbbbbbbb-0000-4000-8000-000000000002', 'Rosa', 'Lim',
        'b1000000-0000-4000-8000-000000000001', 'verified',
        '33333333-3333-4333-8333-333333333333', now()),
       ('bbbbbbbb-0000-4000-8000-000000000003', 'Ben', 'Go',
        'b1000000-0000-4000-8000-000000000001', 'verified',
        '33333333-3333-4333-8333-333333333333', now() - interval '2 days');

create temporary table results (
  persona  text,
  what     text,
  expected text,
  actual   text,
  passed   boolean generated always as (expected = actual) stored
) on commit drop;

create or replace function pg_temp.as_user(p_uid uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v text;
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
  execute p_sql into v;
  execute 'reset role';
  return coalesce(v, 'NULL');
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

/** A location write as `p_uid`, claiming the "just registered" route. */
create or replace function pg_temp.write_point(p_uid uuid, p_owner uuid)
returns text
language sql
as $$
  select pg_temp.as_user(p_uid, format(
    $q$select 'written' from (select public.write_household_location(
         %L, 1.0, 2.0, 5, 'device_gps', now(), true, 'probe')) w$q$, p_owner))
$$;

do $$
declare
  admin uuid := '11111111-1111-4111-8111-111111111111';
  vet   uuid := '22222222-2222-4222-8222-222222222222';
  field uuid := '33333333-3333-4333-8333-333333333333';
  gone  uuid := '44444444-4444-4444-8444-444444444444';
  other uuid := '55555555-5555-4555-8555-555555555555';
  stored_digest text;
begin
  -- 1. Role and active belong to user administrators ------------------------
  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'promote itself to administrator', '0',
     pg_temp.as_user(field, $q$with u as (update public.profiles set role = 'administrator'
       where id = auth.uid() returning 1) select count(*)::text from u$q$)),
    ('field_personnel', 'still holds no manage_users afterwards', 'false',
     pg_temp.as_user(field, $q$select public.has_capability('manage_users')::text$q$)),
    ('deactivated', 'switch itself back on', '0',
     pg_temp.as_user(gone, $q$with u as (update public.profiles set active = true,
       deactivated_at = null where id = auth.uid() returning 1) select count(*)::text from u$q$)),
    ('deactivated', 'is still not active staff afterwards', 'false',
     pg_temp.as_user(gone, $q$select public.is_active_staff()::text$q$)),
    ('administrator', 'can still change another person''s role', '1',
     pg_temp.as_user(admin, format($q$with u as (update public.profiles set role = 'veterinary_staff'
       where id = %L returning 1) select count(*)::text from u$q$, other))),
    ('audit', 'no profile row was changed by the refused attempts', '0',
     (select count(*)::text from public.profiles
       where (id = field and role <> 'field_personnel') or (id = gone and active)));

  insert into public.profile_capability_grants (profile_id, capability, granted, reason)
  values (field, 'view_exact_location', false, 'Exercise the exact-location scan fallback.');

  -- 2. A stored digest is not a scan -----------------------------------------
  stored_digest := pg_temp.as_user(field, $q$select token_hash from public.nfc_tags limit 1$q$);

  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'can still read a stored digest (the premise)', 'true',
     (stored_digest ~ '^[0-9a-f]{64}$')::text),
    ('field_personnel', 'call the digest resolver directly', 'RAISED 42501',
     pg_temp.as_user(field, format($q$select result::text from public.resolve_scan(%L)$q$, stored_digest))),
    ('field_personnel', 'present the stored digest as a token', 'unknown',
     pg_temp.as_user(field, format($q$select result::text from public.resolve_scan_token(%L)$q$, stored_digest))),
    ('field_personnel', 'has earned no location access from it', 'false',
     pg_temp.as_user(field, $q$select public.can_view_exact_location('bbbbbbbb-0000-4000-8000-000000000001')::text$q$)),
    ('field_personnel', 'cannot overwrite that household by claiming entitlement', 'RAISED 42501',
     pg_temp.write_point(field, 'bbbbbbbb-0000-4000-8000-000000000001'));

  -- 3. Household location: entitlement decided by the database ---------------
  insert into results (persona, what, expected, actual) values
    ('deactivated', 'cannot overwrite a household by claiming entitlement', 'RAISED 42501',
     pg_temp.write_point(gone, 'bbbbbbbb-0000-4000-8000-000000000001')),
    ('field_personnel', 'cannot add the first point to a household it registered before revocation',
     'RAISED 42501', pg_temp.write_point(field, 'bbbbbbbb-0000-4000-8000-000000000002'));

  insert into public.profile_capability_grants (profile_id, capability, granted, reason)
  values (field, 'register_records', true, 'Allow this registrant to record first points.');

  insert into results (persona, what, expected, actual) values
    ('field_personnel with register_records', 'can give a household it registered its first point', 'written',
     pg_temp.write_point(field, 'bbbbbbbb-0000-4000-8000-000000000002')),
    ('field_personnel with register_records', 'cannot use that route to overwrite the point on file', 'RAISED P0002',
     pg_temp.write_point(field, 'bbbbbbbb-0000-4000-8000-000000000002')),
    ('field_personnel with register_records', 'a first point synced two days late still lands', 'written',
     pg_temp.write_point(field, 'bbbbbbbb-0000-4000-8000-000000000003')),
    ('veterinary_staff', 'claim to be a household''s registrant by editing created_by', '1:null',
     pg_temp.as_user(vet, $q$with u as (update public.owners set created_by = auth.uid()
       where id = 'bbbbbbbb-0000-4000-8000-000000000001' returning created_by)
       select count(*) || ':' || coalesce(string_agg(created_by::text, ','), 'null') from u$q$)),
    ('veterinary_staff', 'move a household''s point with a plain update', 'RAISED 42501',
     pg_temp.as_user(vet, $q$update public.owners set location_source = 'manual_pin'
       where id = 'bbbbbbbb-0000-4000-8000-000000000001' returning 'changed'$q$)),
    ('field_personnel', 'cannot fabricate an applied sync ledger row', 'RAISED 42501',
     pg_temp.as_user(field, $q$
       with forged as (
         insert into public.sync_operations (client_operation_id, profile_id, entity, entity_id,
                                             operation, payload, status)
         values ('dddddddd-0000-4000-8000-000000000001', auth.uid(), 'owner_draft',
                 'bbbbbbbb-0000-4000-8000-000000000001', 'insert', '{}'::jsonb, 'applied')
         returning 1)
       select status from public.apply_sync_operation(
         'dddddddd-0000-4000-8000-000000000002', 'household_location',
         '{"longitude": 5, "latitude": 6, "source": "device_gps"}'::jsonb, now(), null,
         'dddddddd-0000-4000-8000-000000000001')
       where (select count(*) from forged) = 1$q$)),
    ('audit', 'the protected household''s point is unchanged', 'true',
     (select (household_location = public.make_household_point(124.6412, 8.4761))::text
        from public.owners where id = 'bbbbbbbb-0000-4000-8000-000000000001'));

  -- A real token still works, last so it cannot mask the probes above. ------
  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'a real scan of the collar still resolves', 'known',
     pg_temp.as_user(field, $q$select result::text from public.resolve_scan_token('tok-bantay')$q$)),
    ('field_personnel', 'and earns that household''s location', 'true',
     pg_temp.as_user(field, $q$select public.can_view_exact_location('bbbbbbbb-0000-4000-8000-000000000001')::text$q$));
end $$;

select persona, what, expected, actual, passed from results order by passed, persona, what;

do $$
declare
  n_total integer;
  n_failed integer;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;
  if n_total < 21 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;
  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;
  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
