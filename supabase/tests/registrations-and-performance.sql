-- ===========================================================================
-- Registration counts (migration 045) and performance results (migration 046).
--
-- Proves, as each persona:
--   * `registration_counts` counts for everyone it should, keeps archived
--     records apart, and puts a registration in the pilot city's month;
--   * `record_performance_attempts` takes results from any active member of
--     staff — field personnel included — stamps them as the caller, skips a
--     resend, and refuses an inactive account;
--   * the table itself cannot be written directly, and only exporters read it.
--
-- One transaction, rolled back. Hidden rows are measured as counts and
-- forbidden calls as caught errors, never one assumed from the other.
-- ===========================================================================

begin;

set local client_min_messages = warning;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       email, 'x', now(), now(), now()
from (values
  ('11111111-1111-4111-8111-111111111111'::uuid, 'admin@perf.local'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@perf.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@perf.local'),
  ('44444444-4444-4444-8444-444444444444'::uuid, 'gone@perf.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('11111111-1111-4111-8111-111111111111', 'Ana Reyes',      'administrator',    true,  null),
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos',      'veterinary_staff', true,  null),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',       'field_personnel',  true,  null),
  ('44444444-4444-4444-8444-444444444444', 'Former Officer', 'administrator',    false, now());

/*
  Two households and three animals registered in a month nothing else uses,
  one of each archived. The first household was registered at 23:30 UTC on
  31 January 2031 — 07:30 on 1 February in Cagayan de Oro — so it must count
  in FEBRUARY.
*/
insert into public.owners (id, first_name, last_name, barangay_id, registration_status,
                           created_at, archived_at, archive_reason)
values
  ('bbbbbbbb-0000-4000-8000-000000000101', 'Early', 'Riser',
   'b1000000-0000-4000-8000-000000000001', 'verified',
   '2031-01-31T23:30:00Z', null, null),
  ('bbbbbbbb-0000-4000-8000-000000000102', 'Moved', 'Away',
   'b1000000-0000-4000-8000-000000000001', 'verified',
   '2031-02-10T02:00:00Z', '2031-03-01T02:00:00Z', 'Moved out of the city.');

insert into public.pets (id, owner_id, name, species, sex, registration_status,
                         created_at, archived_at, archive_reason)
values
  ('cccccccc-0000-4000-8000-000000000101', 'bbbbbbbb-0000-4000-8000-000000000101',
   'Live One', 'dog', 'male', 'verified', '2031-02-02T02:00:00Z', null, null),
  ('cccccccc-0000-4000-8000-000000000102', 'bbbbbbbb-0000-4000-8000-000000000101',
   'Live Two', 'cat', 'female', 'verified', '2031-02-03T02:00:00Z', null, null),
  ('cccccccc-0000-4000-8000-000000000103', 'bbbbbbbb-0000-4000-8000-000000000102',
   'Gone One', 'dog', 'unknown', 'verified', '2031-02-11T02:00:00Z',
   '2031-03-01T02:00:00Z', 'Died.');

create temporary table results (
  id       serial primary key,
  persona  text not null,
  what     text not null,
  expected text not null,
  actual   text not null,
  passed   boolean generated always as (expected = actual) stored
) on commit drop;

/** Run a scalar query as a persona; any error comes back as its SQLSTATE. */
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

-- ---------------------------------------------------------------------------
-- registration_counts
-- ---------------------------------------------------------------------------

do $$
declare
  p record;
  feb text := $q$
    select string_agg(kind || ':' || archived || '=' || registered, ' ' order by kind, archived)
      from public.registration_counts() where month = '2031-02'
  $q$;
begin
  for p in select * from (values
    ('administrator',    '11111111-1111-4111-8111-111111111111'::uuid),
    ('veterinary_staff', '22222222-2222-4222-8222-222222222222'::uuid),
    ('field_personnel',  '33333333-3333-4333-8333-333333333333'::uuid)
  ) as v(persona, uid) loop
    insert into results (persona, what, expected, actual) values
      (p.persona, 'counts February 2031, archived apart, in the pilot''s month',
       'owner:false=1 owner:true=1 pet:false=2 pet:true=1', pg_temp.as_user(p.uid, feb));
  end loop;

  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'nothing counted in UTC''s January for the 07:30 household',
     'NULL', pg_temp.as_user('33333333-3333-4333-8333-333333333333',
       $q$select count(*)::text from public.registration_counts() where month = '2031-01' having count(*) > 0$q$)),
    ('anon', 'may not call it', 'RAISED 42501',
     pg_temp.as_anon($q$select count(*)::text from public.registration_counts()$q$));
end $$;

-- ---------------------------------------------------------------------------
-- record_performance_attempts, and the table behind it
-- ---------------------------------------------------------------------------

do $$
declare
  batch text := $j$[{
    "attempt_id": "dddddddd-0000-4000-8000-000000000001",
    "test_id": "T-01", "platform": "android", "operation": "scan_nfc",
    "status": "success", "error_code": null,
    "occurred_at": "2031-02-02T02:00:00Z",
    "response_start": "2031-02-02T02:00:00Z", "response_end": "2031-02-02T02:00:00.4Z",
    "response_ms": 400.25,
    "lookup_start": "2031-02-02T02:00:00.01Z", "lookup_end": "2031-02-02T02:00:00.13Z",
    "lookup_ms": 120.5,
    "record_start": null, "record_end": null, "record_ms": null
  }, {
    "attempt_id": "dddddddd-0000-4000-8000-000000000002",
    "test_id": "T-01", "platform": "android", "operation": "scan_nfc",
    "status": "failed_offline", "error_code": null,
    "occurred_at": "2031-02-02T02:01:00Z",
    "response_start": "2031-02-02T02:01:00Z", "response_end": "2031-02-02T02:01:08Z",
    "response_ms": 8000,
    "lookup_start": "2031-02-02T02:01:00Z", "lookup_end": "2031-02-02T02:01:08Z",
    "lookup_ms": 8000,
    "record_start": null, "record_end": null, "record_ms": null
  }]$j$;
  bad text := $j$[{
    "attempt_id": "dddddddd-0000-4000-8000-000000000003",
    "test_id": "T-01", "platform": "android", "operation": "scan_nfc",
    "status": "success", "error_code": "Owner Maria Santos",
    "occurred_at": "2031-02-02T02:00:00Z"
  }]$j$;
  field uuid := '33333333-3333-4333-8333-333333333333';
  admin uuid := '11111111-1111-4111-8111-111111111111';
  vet   uuid := '22222222-2222-4222-8222-222222222222';
  gone  uuid := '44444444-4444-4444-8444-444444444444';
  unlabelled text := format($j$[{
    "attempt_id": "dddddddd-0000-4000-8000-000000000010",
    "test_id": null, "platform": "web", "operation": "lookup_typed",
    "status": "no_pet", "error_code": "unknown", "occurred_at": %s,
    "app_version": "web 0.1.0", "interrupted": true
  }]$j$, to_json(now()));
  synced text := format($j$[{
    "attempt_id": "dddddddd-0000-4000-8000-000000000013",
    "test_id": null, "platform": "android", "operation": "sync_batch",
    "status": "success", "error_code": null, "occurred_at": %s,
    "write_start": %s, "write_end": %s, "write_ms": 250.5,
    "write_server_ms": 80.25, "write_db_ms": 50, "batch_size": 4,
    "lookup_server_ms": null, "nfc_wait_ms": 1200
  }]$j$, to_json(now()), to_json(now()), to_json(now()));
  stale text := format($j$[{
    "attempt_id": "dddddddd-0000-4000-8000-000000000011",
    "test_id": null, "platform": "web", "operation": "lookup_typed",
    "status": "success", "error_code": null, "occurred_at": %s
  }]$j$, to_json(now() - interval '31 days'));
begin
  -- A row already past retention, as if left from long ago.
  insert into public.performance_attempts (attempt_id, platform, operation, status, occurred_at)
  values ('dddddddd-0000-4000-8000-000000000012', 'web', 'scan_nfc', 'success',
          now() - interval '40 days');

  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'records a batch of two', '2',
     pg_temp.as_user(field, format('select public.record_performance_attempts(%L::jsonb)::text', batch))),
    ('field_personnel', 'a resend stores nothing again', '0',
     pg_temp.as_user(field, format('select public.record_performance_attempts(%L::jsonb)::text', batch))),
    ('field_personnel', 'free text in the error code is refused', 'RAISED 23514',
     pg_temp.as_user(field, format('select public.record_performance_attempts(%L::jsonb)::text', bad))),
    ('inactive', 'a deactivated account may not record', 'RAISED 42501',
     pg_temp.as_user(gone, format('select public.record_performance_attempts(%L::jsonb)::text', batch))),
    ('anon', 'may not record', 'RAISED 42501',
     pg_temp.as_anon(format('select public.record_performance_attempts(%L::jsonb)::text', batch))),
    ('field_personnel', 'cannot insert into the table directly', 'RAISED 42501',
     pg_temp.as_user(field, $q$insert into public.performance_attempts
        (attempt_id, test_id, platform, operation, status, occurred_at)
        values ('dddddddd-0000-4000-8000-000000000009', 'T-01', 'web', 'scan_nfc', 'success', now())
        returning 'inserted'$q$)),
    ('field_personnel', 'cannot read results back', '0',
     pg_temp.as_user(field, $q$select count(*)::text from public.performance_attempts$q$)),
    ('veterinary_staff', 'cannot read results back', '0',
     pg_temp.as_user(vet, $q$select count(*)::text from public.performance_attempts$q$)),
    ('administrator', 'reads them, stamped with the sender''s role only', '2 by field_personnel',
     pg_temp.as_user(admin, $q$select count(*)::text || ' by ' || string_agg(distinct recorder_role::text, ',')
        from public.performance_attempts where test_id = 'T-01'$q$)),
    ('administrator', 'cannot change a measurement', 'RAISED 42501',
     pg_temp.as_user(admin, $q$update public.performance_attempts set response_ms = 1
        where test_id = 'T-01' returning 'updated'$q$)),
    ('veterinary_staff', 'an ordinary scan needs no label', '1',
     pg_temp.as_user(vet, format('select public.record_performance_attempts(%L::jsonb)::text', unlabelled))),
    ('administrator', 'and keeps its app version and interrupted flag', 'web 0.1.0 true veterinary_staff',
     pg_temp.as_user(admin, $q$select app_version || ' ' || interrupted || ' ' || recorder_role
        from public.performance_attempts where attempt_id = 'dddddddd-0000-4000-8000-000000000010'$q$)),
    ('veterinary_staff', 'an attempt older than thirty days is not stored', '0',
     pg_temp.as_user(vet, format('select public.record_performance_attempts(%L::jsonb)::text', stale))),
    ('field_personnel', 'a phone sync is recorded, with the server''s split', '1',
     pg_temp.as_user(field, format('select public.record_performance_attempts(%L::jsonb)::text', synced))),
    ('administrator', 'and keeps its request, split, batch size and NFC wait',
     'sync_batch 250.50 80.25 50.00 4 1200.00',
     pg_temp.as_user(admin, $q$select operation || ' ' || write_ms || ' ' || write_server_ms || ' '
        || write_db_ms || ' ' || batch_size || ' ' || nfc_wait_ms
        from public.performance_attempts where attempt_id = 'dddddddd-0000-4000-8000-000000000013'$q$)),
    ('administrator', 'rows past thirty days are deleted on the next upload', '0',
     pg_temp.as_user(admin, $q$select count(*)::text from public.performance_attempts
        where occurred_at < now() - interval '30 days'$q$));

  insert into results (persona, what, expected, actual) values
    ('schema', 'no column names the member of staff', '0',
     (select count(*)::text from information_schema.columns
       where table_schema = 'public' and table_name = 'performance_attempts'
         and column_name in ('recorded_by', 'profile_id', 'actor_id')));
end $$;

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

select persona, what, expected, actual, case when passed then 'ok' else 'FAIL' end as result
from results
order by id;

do $$
declare
  n_total  int;
  n_failed int;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;
  if n_total < 22 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;
  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;
  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
