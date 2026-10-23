-- ===========================================================================
-- Numbering blank tags offline (migration 048).
--
-- Proves, as each persona:
--   * a proposed ID nobody has is kept, upper-cased, as confirmed stock;
--   * the same ID proposed by a second phone is NOT kept: that tag is given the
--     next free number and flagged as renumbered (first to sync wins);
--   * a retry of the same numbering returns the same tag, flagged as a replay,
--     and writes nothing new; the same numbering with a different chip is
--     refused;
--   * a tag not read back stays issued;
--   * the audit trail records proposed and final IDs, never the chip's hash;
--   * field personnel and the anonymous role cannot register one.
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
  ('11111111-1111-4111-8111-111111111111'::uuid, 'admin@offline.local'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@offline.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@offline.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('11111111-1111-4111-8111-111111111111', 'Ana Reyes', 'administrator',    true, null),
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos', 'veterinary_staff', true, null),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',  'field_personnel',  true, null);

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
  execute 'set local role authenticated';
  execute p_sql into v;
  execute 'reset role';
  return coalesce(v, 'NULL');
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

create or replace function pg_temp.as_anon(p_sql text)
returns text
language plpgsql
as $$
declare
  v text;
begin
  perform set_config('request.jwt.claims', '', true);
  execute 'set local role anon';
  execute p_sql into v;
  execute 'reset role';
  return coalesce(v, 'NULL');
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

/** One call, as `label|renumbered|replayed`. */
create or replace function pg_temp.offline(p_op uuid, p_chip text, p_label text, p_confirmed boolean)
returns text
language sql
as $$
  select format(
    $q$select label || '|' || renumbered || '|' || replayed
         from public.register_offline_nfc_tag_audited(%L, %L, %L, %L, 'tag.issued_offline', null, null, null)$q$,
    p_op, encode(extensions.digest(p_chip, 'sha256'), 'hex'), p_label, p_confirmed)
$$;

do $$
declare
  admin uuid := '11111111-1111-4111-8111-111111111111';
  vet   uuid := '22222222-2222-4222-8222-222222222222';
  field uuid := '33333333-3333-4333-8333-333333333333';
  first_op uuid := 'aaaaaaaa-0000-4000-8000-000000000001';
  renumbered text;
begin
  insert into results (persona, what, expected, actual) values
    ('administrator', 'a free proposed ID is kept, upper-cased',
     'OFFT-0001|false|false',
     pg_temp.as_user(admin, pg_temp.offline(first_op, 'chip-one', 'offt-0001', true)));

  renumbered := pg_temp.as_user(vet, pg_temp.offline(
    'aaaaaaaa-0000-4000-8000-000000000002', 'chip-two', 'OFFT-0001', true));
  insert into results (persona, what, expected, actual) values
    ('veterinary_staff', 'the same ID from a second phone is renumbered to a CDO number',
     'true', (renumbered ~ '^CDO-[0-9]{6}\|true\|false$')::text);

  insert into results (persona, what, expected, actual) values
    ('administrator', 'a retry returns the same tag, as a replay',
     'OFFT-0001|false|true',
     pg_temp.as_user(admin, pg_temp.offline(first_op, 'chip-one', 'OFFT-0001', true))),
    ('administrator', 'the same numbering with a different chip is refused',
     'RAISED 23505',
     pg_temp.as_user(admin, pg_temp.offline(first_op, 'another-chip', 'OFFT-0001', true))),
    ('administrator', 'the retry wrote no second tag',
     '1', (select count(*)::text from public.nfc_tags where client_operation_id = first_op)),
    ('administrator', 'a read-back tag is active and verified stock',
     'active|true|true',
     (select status || '|' || (verified_at is not null) || '|' || (pet_id is null)
        from public.nfc_tags where client_operation_id = first_op)),
    ('field_personnel', 'may not register one', 'RAISED 42501',
     pg_temp.as_user(field, pg_temp.offline(
       'aaaaaaaa-0000-4000-8000-000000000004', 'chip-four', 'OFFT-0004', true))),
    ('anon', 'may not call it', 'RAISED 42501',
     pg_temp.as_anon(pg_temp.offline(
       'aaaaaaaa-0000-4000-8000-000000000005', 'chip-five', 'OFFT-0005', true)));

  perform pg_temp.as_user(admin, pg_temp.offline(
    'aaaaaaaa-0000-4000-8000-000000000003', 'chip-three', 'OFFT-0003', false));
  insert into results (persona, what, expected, actual) values
    ('administrator', 'a tag not read back stays issued', 'issued',
     (select status::text from public.nfc_tags
       where client_operation_id = 'aaaaaaaa-0000-4000-8000-000000000003'));

  -- Its read-back, sent later as the same operation, makes it active.
  insert into results (persona, what, expected, actual) values
    ('administrator', 'a later read-back upgrades it, as a replay',
     'OFFT-0003|false|true',
     pg_temp.as_user(admin, pg_temp.offline(
       'aaaaaaaa-0000-4000-8000-000000000003', 'chip-three', 'OFFT-0003', true)));
  -- Read in its own statement: one statement sees the rows as it began.
  insert into results (persona, what, expected, actual) values
    ('administrator', 'and it is now active and verified',
     'active|true',
     (select status || '|' || (verified_at is not null) from public.nfc_tags
       where client_operation_id = 'aaaaaaaa-0000-4000-8000-000000000003'));

  insert into results (persona, what, expected, actual) values
    ('audit', 'one entry per registration, none for the replay or refusals',
     '3', (select count(*)::text from public.audit_events where action = 'tag.issued_offline')),
    ('audit', 'the renumbered tag''s entry names what was proposed',
     'OFFT-0001|true',
     (select after_data->>'proposed_label' || '|' || (after_data->>'renumbered')
        from public.audit_events
       where action = 'tag.issued_offline' and after_data->>'label' like 'CDO-%')),
    ('audit', 'never records the chip''s hash',
     '0', (select count(*)::text from public.audit_events
            where action = 'tag.issued_offline' and after_data::text ~ '[0-9a-f]{64}'));
end $$;

select persona, what, expected, actual, passed from results order by passed, persona, what;

do $$
declare
  n_total integer;
  n_failed integer;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;
  if n_total < 14 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;
  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;
  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
