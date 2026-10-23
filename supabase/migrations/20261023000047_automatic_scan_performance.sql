-- ===========================================================================
-- Scan performance, collected automatically.
-- ===========================================================================
--
-- Migration 046 recorded scan timings only while somebody switched testing on
-- with a test ID. Now every real scan is measured, so the Reports page can
-- show how the system performs in the field, all the time. Four changes:
--
--   * `test_id` is optional. It is kept as a LABEL for a formal test run;
--     an ordinary scan carries none.
--   * No person. `recorded_by` named the member of staff whose device sent
--     the row; collected on every scan, that is a timeline of each officer's
--     day. Performance is a property of the system, not of a person, so the
--     row keeps the sender's ROLE and nothing that identifies them.
--   * `app_version` and `interrupted` — which build measured it, and whether
--     the app went to the background mid-scan (such an attempt is kept, but
--     its duration says nothing about the system's speed).
--   * Thirty days. Raw rows older than that are deleted by the recording
--     function itself on every call, so retention does not depend on a
--     scheduler being configured.
--   * More than scans. Opening a pet from the list, saving a record and the
--     phone's sync are timed too, and each request carries the server's own
--     account of it (`Server-Timing`: its handler time and the part spent
--     waiting on the database), so a retrieval splits into network, server
--     and database. Plus the NFC wait: from pressing Scan to the tag being
--     read, which includes the person and is kept apart from the response.

alter table public.performance_attempts alter column test_id drop not null;

-- One statement per column, as scripts/check-columns.mjs reads them.
alter table public.performance_attempts add column recorder_role public.user_role;
alter table public.performance_attempts add column app_version text check (app_version ~ '^[A-Za-z0-9 ._+\-]{1,40}$');
alter table public.performance_attempts add column interrupted boolean not null default false;
alter table public.performance_attempts add column nfc_wait_ms numeric(10, 2) check (nfc_wait_ms between 0 and 600000);
alter table public.performance_attempts add column batch_size integer check (batch_size between 0 and 1000);
alter table public.performance_attempts add column lookup_server_ms numeric(10, 2) check (lookup_server_ms between 0 and 600000);
alter table public.performance_attempts add column lookup_db_ms numeric(10, 2) check (lookup_db_ms between 0 and 600000);
alter table public.performance_attempts add column record_server_ms numeric(10, 2) check (record_server_ms between 0 and 600000);
alter table public.performance_attempts add column record_db_ms numeric(10, 2) check (record_db_ms between 0 and 600000);
alter table public.performance_attempts add column write_start timestamptz;
alter table public.performance_attempts add column write_end timestamptz;
alter table public.performance_attempts add column write_ms numeric(10, 2) check (write_ms between 0 and 600000);
alter table public.performance_attempts add column write_server_ms numeric(10, 2) check (write_server_ms between 0 and 600000);
alter table public.performance_attempts add column write_db_ms numeric(10, 2) check (write_db_ms between 0 and 600000);

-- The operations now timed, beyond the two scans.
alter table public.performance_attempts drop constraint performance_attempts_operation_check;
alter table public.performance_attempts
  add constraint performance_attempts_operation_check
  check (operation in ('scan_nfc', 'lookup_typed', 'open_pet', 'save_record', 'sync_batch'));

-- Existing rows: keep the role, drop the person.
update public.performance_attempts a
   set recorder_role = p.role
  from public.profiles p
 where p.id = a.recorded_by;

alter table public.performance_attempts drop column recorded_by;

create index performance_attempts_occurred_idx on public.performance_attempts (occurred_at);

comment on table public.performance_attempts is
  'Timed operations, collected automatically: scans, opening a pet, saving, phone sync. Request spans (tag lookup, pet record, write) with the server''s and database''s share of each, the NFC wait, and the response, with status. No personal or record data; the sender''s role only. Kept for 30 days.';

-- ---------------------------------------------------------------------------
-- Recording a batch — now with the new fields, the role, and retention.
-- ---------------------------------------------------------------------------
create or replace function public.record_performance_attempts(p_attempts jsonb)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
  v_role  public.user_role;
begin
  if not public.is_active_staff() then
    raise exception 'Only active staff may record performance results.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_attempts) is distinct from 'array' or jsonb_array_length(p_attempts) > 50 then
    raise exception 'A batch is an array of at most fifty attempts.' using errcode = '22023';
  end if;

  select role into v_role from public.profiles where id = auth.uid();

  insert into public.performance_attempts (
    attempt_id, test_id, platform, operation, status, error_code, occurred_at,
    response_start, response_end, response_ms,
    lookup_start, lookup_end, lookup_ms,
    record_start, record_end, record_ms,
    app_version, interrupted, recorder_role,
    nfc_wait_ms, batch_size,
    lookup_server_ms, lookup_db_ms, record_server_ms, record_db_ms,
    write_start, write_end, write_ms, write_server_ms, write_db_ms
  )
  select a.attempt_id, a.test_id, a.platform, a.operation, a.status, a.error_code, a.occurred_at,
         a.response_start, a.response_end, a.response_ms,
         a.lookup_start, a.lookup_end, a.lookup_ms,
         a.record_start, a.record_end, a.record_ms,
         a.app_version, coalesce(a.interrupted, false), v_role,
         a.nfc_wait_ms, a.batch_size,
         a.lookup_server_ms, a.lookup_db_ms, a.record_server_ms, a.record_db_ms,
         a.write_start, a.write_end, a.write_ms, a.write_server_ms, a.write_db_ms
    from jsonb_to_recordset(p_attempts) as a (
      attempt_id uuid, test_id text, platform text, operation text, status text,
      error_code text, occurred_at timestamptz,
      response_start timestamptz, response_end timestamptz, response_ms numeric,
      lookup_start timestamptz, lookup_end timestamptz, lookup_ms numeric,
      record_start timestamptz, record_end timestamptz, record_ms numeric,
      app_version text, interrupted boolean,
      nfc_wait_ms numeric, batch_size integer,
      lookup_server_ms numeric, lookup_db_ms numeric,
      record_server_ms numeric, record_db_ms numeric,
      write_start timestamptz, write_end timestamptz, write_ms numeric,
      write_server_ms numeric, write_db_ms numeric
    )
   -- Anything already past retention is not stored in the first place.
   where a.occurred_at >= now() - interval '30 days'
  on conflict (attempt_id) do nothing;

  get diagnostics v_count = row_count;

  -- Thirty days of raw rows, no more.
  delete from public.performance_attempts where occurred_at < now() - interval '30 days';

  return v_count;
end;
$fn$;

comment on function public.record_performance_attempts is
  'Records a batch (at most 50) of timed scan attempts from the calling member of staff, stamped with their role only. Skips attempts already stored and anything older than 30 days, and deletes stored rows past 30 days. Returns how many were new.';

revoke all on function public.record_performance_attempts(jsonb) from public, anon;
grant execute on function public.record_performance_attempts(jsonb) to authenticated;
