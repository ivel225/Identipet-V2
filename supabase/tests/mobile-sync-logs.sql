begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, 'x', now(), now()
from (values
  ('fa000000-0000-4000-8000-000000000001'::uuid, 'field@sync-log.local'),
  ('fa000000-0000-4000-8000-000000000002'::uuid, 'admin@sync-log.local'),
  ('fa000000-0000-4000-8000-000000000003'::uuid, 'inactive@sync-log.local')
) as staff(id, email);
insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('fa000000-0000-4000-8000-000000000001', 'Field Test', 'field_personnel', true, null),
  ('fa000000-0000-4000-8000-000000000002', 'Admin Test', 'administrator', true, null),
  ('fa000000-0000-4000-8000-000000000003', 'Inactive Test', 'administrator', false, now());

do $$ begin
  if has_function_privilege('anon', 'public.record_mobile_sync_logs(jsonb)', 'execute')
    or has_column_privilege('authenticated', 'public.mobile_sync_logs', 'profile_id', 'select')
    or has_column_privilege('authenticated', 'public.mobile_sync_logs', 'entry_id', 'insert')
    or has_column_privilege('authenticated', 'public.mobile_sync_logs', 'status', 'update') then
    raise exception 'Sync log privileges are too broad';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"fa000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
  id uuid := 'fa000000-0000-4000-8000-000000000010';
  pending jsonb := jsonb_build_object(
    'entry_id', id, 'log_kind', 'operation', 'entity', 'scan_event',
    'status', 'pending', 'attempt_count', 0,
    'profile_id', 'fa000000-0000-4000-8000-000000000002'
  );
  synced jsonb := pending || '{"status":"synced","attempt_count":2,"persisted_at":"2026-11-24T02:00:05Z"}';
begin
  perform public.record_mobile_sync_logs(jsonb_build_array(pending));
  perform public.record_mobile_sync_logs(jsonb_build_array(synced));
  perform public.record_mobile_sync_logs(jsonb_build_array(pending));
  if exists (select entry_id from public.mobile_sync_logs where entry_id = id) then
    raise exception 'Field staff without export permission can read sync logs';
  end if;
end $$;

reset role;
do $$ begin
  if (select count(*) from public.mobile_sync_logs where entry_id = 'fa000000-0000-4000-8000-000000000010'
    and profile_id = 'fa000000-0000-4000-8000-000000000001') <> 1 then
    raise exception 'Expected one log belonging to the actual sender';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"fa000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$ begin
  if not exists (select entry_id, status, attempt_count, persisted_at from public.mobile_sync_logs
    where entry_id = 'fa000000-0000-4000-8000-000000000010'
      and status = 'synced' and attempt_count = 2 and persisted_at = '2026-11-24T02:00:05Z') then
    raise exception 'Exporter could not read the latest confirmed log';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"fa000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
do $$ begin
  if exists (select entry_id from public.mobile_sync_logs) then
    raise exception 'Inactive staff can read sync logs';
  end if;
  begin
    perform public.record_mobile_sync_logs('[]');
    raise exception 'Inactive staff can send sync logs';
  exception when insufficient_privilege then null;
  end;
end $$;

rollback;
