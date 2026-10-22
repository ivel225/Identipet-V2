-- ===========================================================================
-- Performance test results: how long a scan took, measured in real use.
-- ===========================================================================
--
-- When a member of staff switches on performance testing (with a test ID), the
-- console and the field app time each scan and send the result here. Two
-- measures per attempt, never added together:
--
--   * data retrieval time — one cloud request, sent to fully received. A scan
--     makes up to two: the tag LOOKUP, then the pet RECORD.
--   * data response time — the user's action to the information on screen.
--
-- Every attempt is kept, failures included, with its status.
--
-- What is NOT here, by design: no person, no animal, no tag code, no record id,
-- no location. The columns are a test ID, what was done, when, how long, and
-- how it ended. This table is diagnostic telemetry, and it must never become a
-- second copy of the register or a trail of who was visited.
--
-- Access:
--   * Recording — any active member of staff, through
--     `record_performance_attempts` only, which stamps the caller as
--     `recorded_by`. Not by inserting into the table: an INSERT that returns
--     its rows would be checked against the SELECT policy below, so a field
--     officer's upload — the people who do the testing — would be refused.
--   * SELECT — `export_reports` only; the results are read through the
--     website's audited export.
--   * No UPDATE or DELETE: a measurement, once taken, is not edited.

create table public.performance_attempts (
  id            uuid primary key default gen_random_uuid(),
  attempt_id    uuid not null unique,
  test_id       text not null
                check (test_id ~ '^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,39}$'),
  platform      text not null check (platform in ('web', 'android')),
  operation     text not null check (operation in ('scan_nfc', 'lookup_typed')),
  status        text not null check (status in (
                  'success', 'success_saved_copy', 'no_pet', 'malformed',
                  'refused', 'failed_offline', 'failed_error', 'abandoned')),
  error_code    text check (error_code ~ '^[a-z0-9_]{1,40}$'),
  occurred_at   timestamptz not null,

  response_start timestamptz,
  response_end   timestamptz,
  response_ms    numeric(10, 2) check (response_ms between 0 and 600000),

  lookup_start   timestamptz,
  lookup_end     timestamptz,
  lookup_ms      numeric(10, 2) check (lookup_ms between 0 and 600000),

  record_start   timestamptz,
  record_end     timestamptz,
  record_ms      numeric(10, 2) check (record_ms between 0 and 600000),

  recorded_by   uuid not null default auth.uid() references public.profiles (id),
  received_at   timestamptz not null default now()
);

comment on table public.performance_attempts is
  'Timed scan attempts from performance testing: retrieval spans (tag lookup, pet record) and the response span, per attempt, with status. No personal or record data.';

create index performance_attempts_test_idx on public.performance_attempts (test_id, occurred_at);

alter table public.performance_attempts enable row level security;

create policy performance_attempts_read_exporters
  on public.performance_attempts
  for select to authenticated
  using (public.has_capability('export_reports'));

-- Migration 032 denies new tables to `authenticated` by default; grant exactly
-- what the policies above can use, and nothing they cannot.
revoke all on public.performance_attempts from public, anon, authenticated;
grant select on public.performance_attempts to authenticated;

-- ---------------------------------------------------------------------------
-- Recording a batch.
-- ---------------------------------------------------------------------------
--
-- SECURITY DEFINER so the insert does not depend on the caller being able to
-- read the table back. What it checks instead: the caller is active staff,
-- the batch is an array of at most fifty, and every row passes the table's
-- own CHECK constraints. `recorded_by` is always the caller. An attempt
-- already stored (a resend after a lost reply) is skipped. Returns how many
-- were new — a count, and nothing else.
create or replace function public.record_performance_attempts(p_attempts jsonb)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  if not public.is_active_staff() then
    raise exception 'Only active staff may record performance results.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_attempts) is distinct from 'array' or jsonb_array_length(p_attempts) > 50 then
    raise exception 'A batch is an array of at most fifty attempts.' using errcode = '22023';
  end if;

  insert into public.performance_attempts (
    attempt_id, test_id, platform, operation, status, error_code, occurred_at,
    response_start, response_end, response_ms,
    lookup_start, lookup_end, lookup_ms,
    record_start, record_end, record_ms,
    recorded_by
  )
  select a.attempt_id, a.test_id, a.platform, a.operation, a.status, a.error_code, a.occurred_at,
         a.response_start, a.response_end, a.response_ms,
         a.lookup_start, a.lookup_end, a.lookup_ms,
         a.record_start, a.record_end, a.record_ms,
         auth.uid()
    from jsonb_to_recordset(p_attempts) as a (
      attempt_id uuid, test_id text, platform text, operation text, status text,
      error_code text, occurred_at timestamptz,
      response_start timestamptz, response_end timestamptz, response_ms numeric,
      lookup_start timestamptz, lookup_end timestamptz, lookup_ms numeric,
      record_start timestamptz, record_end timestamptz, record_ms numeric
    )
  on conflict (attempt_id) do nothing;

  get diagnostics v_count = row_count;
  return v_count;
end;
$fn$;

comment on function public.record_performance_attempts is
  'Records a batch (at most 50) of timed scan attempts for the calling member of staff. Skips attempts already stored. Returns how many were new.';

revoke all on function public.record_performance_attempts(jsonb) from public, anon;
grant execute on function public.record_performance_attempts(jsonb) to authenticated;
