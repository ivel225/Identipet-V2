-- Additive: turning off the upload and export leaves regular sync untouched.
-- Store timing only. The sender account scopes retries and is never exported.
create table public.mobile_sync_logs (
  log_id bigint generated always as identity unique,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  entry_id uuid not null,
  log_kind text not null,
  entity text check (entity in (
    'owner_draft', 'pet_draft', 'scan_event', 'owner_update', 'pet_update',
    'owner_archive', 'pet_archive'
  )),
  status text not null,
  run_created_at timestamptz,
  local_saved_at timestamptz,
  queued_at timestamptz,
  network_restored_at timestamptz,
  sync_started_at timestamptz,
  latest_attempt_started_at timestamptz,
  latest_attempt_finished_at timestamptz,
  sync_finished_at timestamptz,
  cloud_ack_at timestamptz,
  persisted_at timestamptz,
  attempt_count integer check (attempt_count >= 0),
  backlog_count integer check (backlog_count >= 0),
  confirmed_count integer check (confirmed_count between 0 and backlog_count),
  reconnect_delay_ms bigint check (reconnect_delay_ms between 0 and 9007199254740991),
  delay_quality text check (delay_quality in ('measured', 'estimated', 'unavailable')),
  uploaded_at timestamptz not null default now(),
  primary key (profile_id, log_kind, entry_id),
  constraint mobile_sync_logs_kind check (
    (log_kind = 'run' and status in ('open', 'complete', 'nothing_to_sync', 'incomplete')
      and run_created_at is not null and backlog_count is not null and entity is null
      and local_saved_at is null and queued_at is null and persisted_at is null
      and latest_attempt_started_at is null and latest_attempt_finished_at is null)
    or
    (log_kind = 'operation' and status in ('pending', 'syncing', 'synced', 'failed')
      and entity is not null and attempt_count is not null and run_created_at is null
      and network_restored_at is null and sync_started_at is null and backlog_count is null
      and confirmed_count is null and reconnect_delay_ms is null and delay_quality is null)
  )
);

alter table public.mobile_sync_logs enable row level security;
revoke all on table public.mobile_sync_logs from public, anon, authenticated;
grant select (
  log_id, entry_id, log_kind, entity, status, run_created_at, local_saved_at, queued_at,
  network_restored_at, sync_started_at, latest_attempt_started_at, latest_attempt_finished_at,
  sync_finished_at, cloud_ack_at, persisted_at, attempt_count, backlog_count, confirmed_count,
  reconnect_delay_ms, delay_quality, uploaded_at
) on public.mobile_sync_logs to authenticated;

create policy mobile_sync_logs_export on public.mobile_sync_logs
  for select to authenticated using ((select public.has_capability('export_reports')));

-- Active staff can upload their own logs even if they cannot export reports.
-- Identity and upload time are server-owned. Each batch is atomic and replayable.
create or replace function public.record_mobile_sync_logs(p_entries jsonb)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if not public.is_active_staff() then
    raise exception 'Only active staff may upload sync logs.' using errcode = '42501';
  end if;
  if jsonb_typeof(p_entries) is distinct from 'array'
      or octet_length(p_entries::text) > 65536 then
    raise exception 'Expected a sync log batch.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_entries) not between 1 and 50 then
    raise exception 'Expected 1 to 50 sync log entries.' using errcode = '22023';
  end if;

  insert into public.mobile_sync_logs as stored (
    profile_id, entry_id, log_kind, entity, status, run_created_at, local_saved_at,
    queued_at, network_restored_at, sync_started_at, latest_attempt_started_at,
    latest_attempt_finished_at, sync_finished_at, cloud_ack_at, persisted_at,
    attempt_count, backlog_count, confirmed_count, reconnect_delay_ms, delay_quality
  )
  select auth.uid(), e.entry_id, e.log_kind, e.entity, e.status, e.run_created_at,
    e.local_saved_at, e.queued_at, e.network_restored_at, e.sync_started_at,
    e.latest_attempt_started_at, e.latest_attempt_finished_at, e.sync_finished_at,
    e.cloud_ack_at, e.persisted_at, e.attempt_count, e.backlog_count, e.confirmed_count,
    e.reconnect_delay_ms, e.delay_quality
  from jsonb_populate_recordset(null::public.mobile_sync_logs, p_entries) e
  order by e.log_kind, e.entry_id
  on conflict (profile_id, log_kind, entry_id) do update set
    status = excluded.status,
    network_restored_at = coalesce(excluded.network_restored_at, stored.network_restored_at),
    local_saved_at = coalesce(excluded.local_saved_at, stored.local_saved_at),
    queued_at = coalesce(excluded.queued_at, stored.queued_at),
    sync_started_at = coalesce(excluded.sync_started_at, stored.sync_started_at),
    latest_attempt_started_at = coalesce(excluded.latest_attempt_started_at, stored.latest_attempt_started_at),
    latest_attempt_finished_at = excluded.latest_attempt_finished_at,
    sync_finished_at = coalesce(excluded.sync_finished_at, stored.sync_finished_at),
    cloud_ack_at = coalesce(excluded.cloud_ack_at, stored.cloud_ack_at),
    persisted_at = coalesce(excluded.persisted_at, stored.persisted_at),
    attempt_count = coalesce(excluded.attempt_count, stored.attempt_count),
    confirmed_count = coalesce(excluded.confirmed_count, stored.confirmed_count),
    reconnect_delay_ms = coalesce(excluded.reconnect_delay_ms, stored.reconnect_delay_ms),
    delay_quality = coalesce(excluded.delay_quality, stored.delay_quality)
  where stored.entity is not distinct from excluded.entity
    and stored.backlog_count is not distinct from excluded.backlog_count
    and (stored.status = 'open' or excluded.status <> 'open')
    and (stored.status <> 'synced' or excluded.status = 'synced')
    and coalesce(excluded.attempt_count, stored.attempt_count, 0) >= coalesce(stored.attempt_count, 0);

  return jsonb_array_length(p_entries);
end;
$fn$;

revoke all on function public.record_mobile_sync_logs(jsonb) from public, anon;
grant execute on function public.record_mobile_sync_logs(jsonb) to authenticated;
