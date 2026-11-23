-- ===========================================================================
-- Rules the schema stated, enforced for direct writes (migration 050).
--
-- Proves, as each persona:
--   * a vaccination record cannot be edited in place, deleted, or un-archived
--     by a signed-in caller — while a correction still archives the original
--     and adds its replacement;
--   * a live pet cannot be created under, or moved into, an archived
--     household — while ordinary pet creation and moves between live
--     households still work;
--   * a pet cannot be created already pointing at a photo, and no two pets
--     can name the same photo or a path of the wrong shape.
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
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@shape.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@shape.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active) values
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos', 'veterinary_staff', true),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',  'field_personnel',  true);

insert into public.owners (id, first_name, last_name, barangay_id, registration_status) values
  ('bbbbbbbb-0000-4000-8000-000000000001', 'Carmela', 'Aquino',
   'b1000000-0000-4000-8000-000000000001', 'verified'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'Rosa', 'Lim',
   'b1000000-0000-4000-8000-000000000001', 'verified');

insert into public.owners (id, first_name, last_name, barangay_id, registration_status,
                           archived_at, archive_reason) values
  ('bbbbbbbb-0000-4000-8000-000000000009', 'Moved', 'Away',
   'b1000000-0000-4000-8000-000000000001', 'verified', now(), 'Moved out of the city.');

insert into storage.objects (bucket_id, name, user_metadata) values
  ('pet-photos', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpeg',
   '{"sanitizedUploader":"22222222-2222-4222-8222-222222222222"}');

insert into public.pets (id, owner_id, name, species, sex, registration_status, photo_path) values
  ('cccccccc-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000001',
   'Bantay', 'dog', 'male', 'verified', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpeg');

insert into public.vaccination_records (id, pet_id, vaccine_name, date_administered)
values ('dddddddd-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000001',
        'Anti-Rabies', current_date - 30);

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

do $$
declare
  vet   uuid := '22222222-2222-4222-8222-222222222222';
  field uuid := '33333333-3333-4333-8333-333333333333';
begin
  -- 1. Vaccination records ---------------------------------------------------
  insert into results (persona, what, expected, actual) values
    ('veterinary_staff', 'rewrite a vaccination record in place', 'RAISED 42501',
     pg_temp.as_user(vet, $q$update public.vaccination_records set vaccine_name = 'Rewritten'
       where id = 'dddddddd-0000-4000-8000-000000000001' returning 'changed'$q$)),
    ('veterinary_staff', 'delete a vaccination record', 'RAISED 42501',
     pg_temp.as_user(vet, $q$delete from public.vaccination_records
       where id = 'dddddddd-0000-4000-8000-000000000001' returning 'deleted'$q$)),
    ('veterinary_staff', 'correct a vaccination record the proper way', 'true',
     pg_temp.as_user(vet, $q$select (public.correct_vaccination_audited(
       'dddddddd-0000-4000-8000-000000000001', 'Wrong batch number recorded.',
       'Anti-Rabies', current_date - 30, null, null, null, 'LOT-42', null, null, null,
       'vaccination.corrected', null, null, null) is not null)::text$q$)),
    ('veterinary_staff', 'un-archive the corrected original', 'RAISED 42501',
     pg_temp.as_user(vet, $q$update public.vaccination_records
       set archived_at = null, archived_by = null, archive_reason = null
       where id = 'dddddddd-0000-4000-8000-000000000001' returning 'restored'$q$)),
    ('veterinary_staff', 'the original is archived and its replacement is live', '1|1',
     pg_temp.as_user(vet, $q$select count(*) filter (where archived_at is not null) || '|' ||
             count(*) filter (where archived_at is null and corrected_from_id is not null)
        from public.vaccination_records
       where id = 'dddddddd-0000-4000-8000-000000000001'
          or corrected_from_id = 'dddddddd-0000-4000-8000-000000000001'$q$));

  -- 2. Live pets only under live households -----------------------------------
  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'register a pet under an archived household', 'RAISED 23503',
     pg_temp.as_user(field, $q$select public.create_pet_audited(
       'bbbbbbbb-0000-4000-8000-000000000009', 'Orphan', 'dog', null, 'male', null, null, null,
       'verified', 'pet.created', null, null, null)::text$q$)),
    ('field_personnel', 'register a pet under a live household', 'true',
     pg_temp.as_user(field, $q$select (public.create_pet_audited(
       'bbbbbbbb-0000-4000-8000-000000000002', 'Muning', 'cat', null, 'female', null, null, null,
       'verified', 'pet.created', null, null, null) is not null)::text$q$)),
    ('veterinary_staff', 'move a live pet into an archived household', 'RAISED 23503',
     pg_temp.as_user(vet, $q$update public.pets set owner_id = 'bbbbbbbb-0000-4000-8000-000000000009'
       where id = 'cccccccc-0000-4000-8000-000000000001' returning 'moved'$q$)),
    ('veterinary_staff', 'move a live pet to another live household', 'moved',
     pg_temp.as_user(vet, $q$update public.pets set owner_id = 'bbbbbbbb-0000-4000-8000-000000000002'
       where id = 'cccccccc-0000-4000-8000-000000000001' returning 'moved'$q$));

  -- 3. One photo, one pet ------------------------------------------------------
  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'create a pet already pointing at another pet''s photo', 'RAISED 42501',
     pg_temp.as_user(field, $q$insert into public.pets (owner_id, name, species, sex,
       registration_status, photo_path)
       values ('bbbbbbbb-0000-4000-8000-000000000002', 'Decoy', 'cat', 'female', 'verified',
               'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpeg') returning 'created'$q$));
end $$;

-- Uniqueness and shape, checked as the table owner so no policy is in the way.
do $$
begin
  insert into results (persona, what, expected, actual) values
    ('database', 'a second pet cannot name the same photo', 'RAISED 23505', 'pending');
  begin
    update public.pets set photo_path = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpeg'
     where name = 'Muning';
    update results set actual = 'ALLOWED' where what = 'a second pet cannot name the same photo';
  exception when unique_violation then
    update results set actual = 'RAISED 23505' where what = 'a second pet cannot name the same photo';
  end;

  insert into results (persona, what, expected, actual) values
    ('database', 'a photo path of the wrong shape is refused', 'RAISED 23514', 'pending');
  begin
    update public.pets set photo_path = '../other/notanid.svg' where name = 'Muning';
    update results set actual = 'ALLOWED' where what = 'a photo path of the wrong shape is refused';
  exception when check_violation then
    update results set actual = 'RAISED 23514' where what = 'a photo path of the wrong shape is refused';
  end;
end $$;

select persona, what, expected, actual, passed from results order by passed, persona, what;

do $$
declare
  n_total integer;
  n_failed integer;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;
  if n_total < 12 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;
  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;
  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
