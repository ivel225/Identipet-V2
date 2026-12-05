-- ===========================================================================
-- Pet sex is Male or Female for every new or edited animal.
--
-- `unknown` stays in the enum for animals already stored that way. This proves
-- the table refuses to create or set it again, that old unknown rows keep
-- working until someone chooses a sex, and that one queued sync item with no
-- valid sex is rejected on its own while the rest of its batch still applies.
--
-- Runs inside one transaction and rolls back, so it leaves nothing behind.
-- ===========================================================================

begin;

set local client_min_messages = warning;

-- ---------------------------------------------------------------------------
-- Persona and household
-- ---------------------------------------------------------------------------

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('a5000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'vet@sex.local', 'x', now(), now(), now());

insert into public.profiles (id, display_name, role, active, deactivated_at)
values ('a5000000-0000-4000-8000-000000000001', 'Dr Sex', 'veterinary_staff', true, null);

-- Field changes to a record need edit rights, so they run as an administrator.
insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
values ('a5000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
        'authenticated', 'authenticated', 'admin@sex.local', 'x', now(), now(), now());

insert into public.profiles (id, display_name, role, active, deactivated_at)
values ('a5000000-0000-4000-8000-000000000002', 'Ana Sex', 'administrator', true, null);

insert into public.owners (id, first_name, last_name)
values ('a5000000-0000-4000-8000-000000000010', 'Sex', 'Household');

-- An animal that is already stored with `unknown`, as the 18 live rows are.
-- Written with the guard switched off, exactly as the data was before this
-- migration. The switch is transactional, so the rollback restores it.
-- A verified pet that already has `male` for the update-to-unknown probes.
insert into public.pets (id, owner_id, name, species, sex, registration_status)
values ('a5000000-0000-4000-8000-0000000000a4',
        'a5000000-0000-4000-8000-000000000010', 'Known Male', 'dog', 'male', 'verified');

alter table public.pets disable trigger pets_require_sex_choice;
insert into public.pets (id, owner_id, name, species, sex, registration_status)
values
  ('a5000000-0000-4000-8000-0000000000a1', 'a5000000-0000-4000-8000-000000000010',
   'Old Unknown A', 'cat', 'unknown', 'verified'),
  ('a5000000-0000-4000-8000-0000000000a2', 'a5000000-0000-4000-8000-000000000010',
   'Old Unknown B', 'dog', 'unknown', 'verified'),
  ('a5000000-0000-4000-8000-0000000000a3', 'a5000000-0000-4000-8000-000000000010',
   'Old Unknown C', 'dog', 'unknown', 'verified');
alter table public.pets enable trigger pets_require_sex_choice;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------

create temporary table results (
  id       serial primary key,
  area     text not null,
  what     text not null,
  expected text not null,
  actual   text,
  -- A missing value (null) is a failure, never a silent pass.
  passed   boolean generated always as (coalesce(expected = actual, false)) stored
) on commit drop;

/*
  Run one statement and say how it ended: 'ok', 'refused' for exactly the
  Male-or-Female refusal, or the raw error for anything else. A different
  error is a FAIL, not a refusal, so it cannot pass a "refused" probe.
*/
create or replace function pg_temp.sex_outcome(p_sql text)
returns text
language plpgsql
as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  if sqlstate = '23514' and sqlerrm = 'Choose Male or Female.' then
    return 'refused';
  end if;
  return 'RAISED ' || sqlstate || ' ' || sqlerrm;
end $$;

/*
  Apply one queued pet as a staff persona through the function the phone
  calls, and report 'status reason_code' ('-' when there is none). SECURITY
  INVOKER from the caller's side: the role is switched to authenticated so the
  function's auth.uid() and capability checks see the persona.
*/
create or replace function pg_temp.sync_v2(
  p_uid uuid, p_op uuid, p_entity public.sync_entity, p_payload jsonb,
  p_owner uuid default null, p_owner_op uuid default null,
  p_target uuid default null, p_base integer default null
)
returns text
language plpgsql
as $$
declare
  v_status text;
  v_code   text;
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select status, reason_code into v_status, v_code
    from public.apply_sync_operation_v2(p_op, p_entity, p_payload, now(),
                                        p_owner, p_owner_op, p_target, p_base);
  execute 'reset role';
  return coalesce(v_status, 'NOTHING') || ' ' || coalesce(v_code, '-');
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

-- ---------------------------------------------------------------------------
-- Probes
-- ---------------------------------------------------------------------------

-- Schema: the default is gone, the guard is on, the enum still holds the old value.
insert into results (area, what, expected, actual) values
  ('schema', 'pets.sex has no default', 'true',
     (select (column_default is null)::text from information_schema.columns
       where table_schema = 'public' and table_name = 'pets' and column_name = 'sex')),
  ('schema', 'the guard trigger is attached and enabled', '1',
     (select count(*)::text from pg_trigger
       where tgrelid = 'public.pets'::regclass and tgname = 'pets_require_sex_choice'
         and tgenabled = 'O' and not tgisinternal)),
  ('schema', 'unknown is still a stored pet_sex value', '1',
     (select count(*)::text from pg_enum e join pg_type t on t.oid = e.enumtypid
       where t.typname = 'pet_sex' and e.enumlabel = 'unknown'));

-- Inserts.
insert into results (area, what, expected, actual) values
  ('insert', 'a new animal with sex unknown is refused', 'refused',
     pg_temp.sex_outcome($q$insert into public.pets (owner_id, name, species, sex)
       values ('a5000000-0000-4000-8000-000000000010', 'Probe Unknown', 'dog', 'unknown')$q$)),
  ('insert', 'a new animal with no sex is refused', 'refused',
     pg_temp.sex_outcome($q$insert into public.pets (owner_id, name, species)
       values ('a5000000-0000-4000-8000-000000000010', 'Probe Missing', 'dog')$q$)),
  ('insert', 'a new animal with an explicit null sex is refused', 'refused',
     pg_temp.sex_outcome($q$insert into public.pets (owner_id, name, species, sex)
       values ('a5000000-0000-4000-8000-000000000010', 'Probe Null', 'dog', null)$q$)),
  ('insert', 'a new animal with sex male is accepted', 'ok',
     pg_temp.sex_outcome($q$insert into public.pets (owner_id, name, species, sex)
       values ('a5000000-0000-4000-8000-000000000010', 'Probe Male', 'dog', 'male')$q$)),
  ('insert', 'a new animal with sex female is accepted', 'ok',
     pg_temp.sex_outcome($q$insert into public.pets (owner_id, name, species, sex)
       values ('a5000000-0000-4000-8000-000000000010', 'Probe Female', 'cat', 'female')$q$));

-- Old unknown rows keep working; only a CHANGE to unknown is refused.
insert into results (area, what, expected, actual) values
  ('legacy', 'an old unknown animal can be renamed without choosing a sex', 'ok',
     pg_temp.sex_outcome($q$update public.pets set name = 'Old Unknown A renamed'
       where id = 'a5000000-0000-4000-8000-0000000000a1'$q$)),
  ('legacy', 'an old unknown animal can be archived without choosing a sex', 'ok',
     pg_temp.sex_outcome($q$update public.pets set archived_at = now(),
       archive_reason = 'Archived in the sex test.'
       where id = 'a5000000-0000-4000-8000-0000000000a2'$q$)),
  ('legacy', 'an old unknown animal can be given a real sex', 'ok',
     pg_temp.sex_outcome($q$update public.pets set sex = 'female'
       where id = 'a5000000-0000-4000-8000-0000000000a3'$q$)),
  ('legacy', 'an old unknown animal re-saved still unknown is not a change', 'ok',
     pg_temp.sex_outcome($q$update public.pets set sex = 'unknown'
       where id = 'a5000000-0000-4000-8000-0000000000a1'$q$));

insert into results (area, what, expected, actual) values
  ('legacy', 'the old unknown animal keeps unknown after an unrelated edit', 'unknown',
     (select sex::text from public.pets where id = 'a5000000-0000-4000-8000-0000000000a1'));

-- Updates that CHANGE sex to unknown or to nothing are refused, and change nothing.
insert into results (area, what, expected, actual) values
  ('update', 'a male animal cannot be changed to unknown', 'refused',
     pg_temp.sex_outcome($q$update public.pets set sex = 'unknown'
       where id = 'a5000000-0000-4000-8000-0000000000a4'$q$)),
  ('update', 'an animal cannot be changed to no sex', 'refused',
     pg_temp.sex_outcome($q$update public.pets set sex = null
       where id = 'a5000000-0000-4000-8000-0000000000a4'$q$));

insert into results (area, what, expected, actual) values
  ('update', 'the refused changes leave the animal male', 'male',
     (select sex::text from public.pets where id = 'a5000000-0000-4000-8000-0000000000a4'));

-- Sync: a bad sex is a rejected item; the next item in the same batch still applies.
insert into results (area, what, expected, actual) values
  ('sync', 'a queued animal with sex unknown is rejected as invalid payload',
     'rejected invalid_payload',
     pg_temp.sync_v2('a5000000-0000-4000-8000-000000000001',
       'a5000000-0000-4000-8000-0000000000e1', 'pet_draft',
       '{"name":"Batch Unknown","species":"dog","sex":"unknown"}'::jsonb,
       'a5000000-0000-4000-8000-000000000010', null)),
  ('sync', 'a queued animal with no sex is rejected as invalid payload',
     'rejected invalid_payload',
     pg_temp.sync_v2('a5000000-0000-4000-8000-000000000001',
       'a5000000-0000-4000-8000-0000000000e2', 'pet_draft',
       '{"name":"Batch No Sex","species":"dog"}'::jsonb,
       'a5000000-0000-4000-8000-000000000010', null)),
  ('sync', 'the next animal in the same batch is still applied', 'applied -',
     pg_temp.sync_v2('a5000000-0000-4000-8000-000000000001',
       'a5000000-0000-4000-8000-0000000000e3', 'pet_draft',
       '{"name":"Batch Male","species":"dog","sex":"male"}'::jsonb,
       'a5000000-0000-4000-8000-000000000010', null));

/*
  Separate statements on purpose: a subquery in the same INSERT as the sync
  calls runs on the statement's snapshot and cannot see what they wrote, so
  these two checks would pass whatever the sync calls did.
*/
insert into results (area, what, expected, actual) values
  ('sync', 'the rejected animals were not written', '0',
     (select count(*)::text from public.pets
       where name in ('Batch Unknown', 'Batch No Sex'))),
  ('sync', 'the applied animal was written as male', 'male',
     (select sex::text from public.pets where name = 'Batch Male'));

insert into results (area, what, expected, actual) values
  ('sync', 'the rejected item resent with a corrected sex is applied', 'applied -',
     pg_temp.sync_v2('a5000000-0000-4000-8000-000000000001',
       'a5000000-0000-4000-8000-0000000000e1', 'pet_draft',
       '{"name":"Batch Unknown","species":"dog","sex":"female"}'::jsonb,
       'a5000000-0000-4000-8000-000000000010', null));

insert into results (area, what, expected, actual) values
  ('sync', 'and the resent animal is stored as female', 'female',
     (select sex::text from public.pets where name = 'Batch Unknown'));

-- Field changes (pet_update) go through the same guard: a sex of unknown is a
-- rejected item, and an edit that leaves an old unknown sex alone still applies.
insert into results (area, what, expected, actual) values
  ('sync', 'a field change that sets an animal to unknown is rejected', 'rejected invalid_payload',
     pg_temp.sync_v2('a5000000-0000-4000-8000-000000000002',
       'a5000000-0000-4000-8000-0000000000e4', 'pet_update',
       '{"sex":"unknown"}'::jsonb, null, null,
       'a5000000-0000-4000-8000-0000000000a4',
       (select version from public.pets where id = 'a5000000-0000-4000-8000-0000000000a4'))),
  ('sync', 'a field change that keeps an old unknown animal unknown is applied', 'applied -',
     pg_temp.sync_v2('a5000000-0000-4000-8000-000000000002',
       'a5000000-0000-4000-8000-0000000000e5', 'pet_update',
       '{"name":"Old Unknown A synced"}'::jsonb, null, null,
       'a5000000-0000-4000-8000-0000000000a1',
       (select version from public.pets where id = 'a5000000-0000-4000-8000-0000000000a1')));

insert into results (area, what, expected, actual) values
  ('sync', 'the rejected field change left the animal male', 'male',
     (select sex::text from public.pets where id = 'a5000000-0000-4000-8000-0000000000a4')),
  ('sync', 'the accepted field change left the old animal unknown', 'unknown',
     (select sex::text from public.pets where id = 'a5000000-0000-4000-8000-0000000000a1'));

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

\echo ''
\echo '=== pet sex: Male or Female for new and edited animals ==='
select
  case when passed then ' ok ' else 'FAIL' end as result,
  area,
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

  if n_total < 20 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;

  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;

  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
