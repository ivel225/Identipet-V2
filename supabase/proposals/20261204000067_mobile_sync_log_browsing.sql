-- Read and export uploaded sync diagnostics through the audit capability.
-- Keep the uploader, its payload and existing column grants unchanged.
alter policy mobile_sync_logs_export on public.mobile_sync_logs
  using (
    (select public.has_capability('view_audit_log'))
    and not (select public.has_role('field_personnel'))
  );

create index if not exists mobile_sync_logs_uploaded_at_idx
  on public.mobile_sync_logs (uploaded_at desc, log_id desc);

-- `or replace` so an interrupted manual apply can simply be run again; the
-- policy change and the index above are already safe to repeat.
create or replace function public.read_mobile_sync_logs(
  p_staff text,
  p_from date,
  p_to date,
  p_status text,
  p_page integer,
  p_page_size integer,
  p_export boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  result jsonb;
  page_size integer := least(greatest(coalesce(p_page_size, 20), 1), 200);
  export_all boolean := coalesce(p_export, false);
begin
  -- The privileged join is used only to expose the display name. Match the
  -- direct-read policy explicitly and never return the staff ID.
  if not public.has_capability('view_audit_log') or public.has_role('field_personnel') then
    raise exception 'Only audit readers may read mobile sync logs.' using errcode = '42501';
  end if;

  if length(p_staff) > 120
    or p_from >= p_to
    or p_status not in ('open', 'complete', 'nothing_to_sync', 'incomplete', 'pending', 'syncing', 'synced', 'failed') then
    raise exception 'Invalid mobile sync log filters.' using errcode = '22023';
  end if;

  -- A single statement keeps the count and rows consistent when a phone
  -- updates statuses mid-export. Only the selected window is serialized.
  with matched as not materialized (
    select
      l.log_id, l.log_kind, l.entry_id, l.entity, l.status, l.run_created_at,
      l.local_saved_at, l.queued_at, l.network_restored_at, l.sync_started_at,
      l.latest_attempt_started_at, l.latest_attempt_finished_at, l.sync_finished_at,
      l.cloud_ack_at, l.persisted_at, l.attempt_count, l.backlog_count, l.confirmed_count,
      l.reconnect_delay_ms, l.delay_quality, l.uploaded_at, p.display_name as staff_name
    from public.mobile_sync_logs l
    join public.profiles p on p.id = l.profile_id
    where (p_staff is null or strpos(lower(p.display_name), lower(p_staff)) > 0)
      and (p_from is null or l.uploaded_at >= (p_from::timestamp at time zone 'UTC'))
      and (p_to is null or l.uploaded_at < (p_to::timestamp at time zone 'UTC'))
      and (p_status is null or l.status = p_status)
  ),
  counted as (select count(*) as total from matched),
  bounds as (
    select total, least(greatest(coalesce(p_page, 1), 1),
      greatest((total + page_size - 1) / page_size, 1)) as page
    from counted
  ),
  paged as (
    select * from matched
    order by uploaded_at desc, log_id desc
    limit case when export_all then
      case when (select total from bounds) <= 10000 then 10000 else 0 end
    else page_size end
    offset case when export_all then 0 else ((select page from bounds) - 1) * page_size end
  )
  select jsonb_build_object(
    'total', total,
    'rows', coalesce((
      select jsonb_agg(to_jsonb(paged) - 'log_id' order by uploaded_at desc, log_id desc)
      from paged
    ), '[]'::jsonb)
  ) into result from bounds;
  return result;
end;
$$;

revoke all on function public.read_mobile_sync_logs(text, date, date, text, integer, integer, boolean)
  from public, anon;
grant execute on function public.read_mobile_sync_logs(text, date, date, text, integer, integer, boolean)
  to authenticated;
