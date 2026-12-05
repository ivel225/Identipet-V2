begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, 'x', now(), now()
from (values
  ('b7000000-0000-4000-8000-000000000001'::uuid, 'browsing-field@test.local'),
  ('b7000000-0000-4000-8000-000000000002'::uuid, 'browsing-auditor@test.local'),
  ('b7000000-0000-4000-8000-000000000003'::uuid, 'browsing-report@test.local'),
  ('b7000000-0000-4000-8000-000000000004'::uuid, 'browsing-inactive@test.local')
) as staff(id, email);
insert into public.profiles (id, role, display_name, active, deactivated_at) values
  ('b7000000-0000-4000-8000-000000000001', 'field_personnel', 'Field Test', true, null),
  ('b7000000-0000-4000-8000-000000000002', 'veterinary_staff', 'Audit Test', true, null),
  ('b7000000-0000-4000-8000-000000000003', 'veterinary_staff', 'Report Test', true, null),
  ('b7000000-0000-4000-8000-000000000004', 'administrator', 'Inactive Test', false, now());

-- Grants are stamped with auth.uid() by a trigger, so someone must be signed in.
select set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000004","role":"authenticated"}', true);
insert into public.profile_capability_grants (profile_id, capability, granted, reason, granted_by) values
  ('b7000000-0000-4000-8000-000000000001', 'view_audit_log', true, 'Field must stay excluded', 'b7000000-0000-4000-8000-000000000004'),
  ('b7000000-0000-4000-8000-000000000002', 'view_audit_log', true, 'Audit without reports', 'b7000000-0000-4000-8000-000000000004'),
  ('b7000000-0000-4000-8000-000000000003', 'export_reports', true, 'Report without audit', 'b7000000-0000-4000-8000-000000000004');

insert into public.mobile_sync_logs (profile_id, entry_id, log_kind, entity, status, attempt_count, uploaded_at)
select 'b7000000-0000-4000-8000-000000000001'::uuid, gen_random_uuid(), 'operation', 'scan_event',
  'failed', 2, '2026-12-02T00:00:00Z'::timestamptz from generate_series(1, 21)
union all
select 'b7000000-0000-4000-8000-000000000001', gen_random_uuid(), 'operation', 'scan_event', 'pending', 0, '2026-12-02T00:00:00Z'::timestamptz
union all
select 'b7000000-0000-4000-8000-000000000002', gen_random_uuid(), 'operation', 'scan_event', 'failed', 1, '2026-12-02T00:00:00Z'::timestamptz
union all
select 'b7000000-0000-4000-8000-000000000001', gen_random_uuid(), 'operation', 'scan_event', 'failed', 1, '2026-12-03T00:00:00Z'::timestamptz;

do $$ begin
  if has_function_privilege('anon', 'public.read_mobile_sync_logs(text,date,date,text,integer,integer,boolean)', 'execute')
    or has_column_privilege('authenticated', 'public.mobile_sync_logs', 'profile_id', 'select') then
    raise exception 'Broad privileges expose sync logs or staff identifiers';
  end if;
end $$;

select set_config('request.jwt.claims', '{"sub":"b7000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$
declare
  first_page jsonb := public.read_mobile_sync_logs('field', '2026-12-02', '2026-12-03', 'failed', 1, 20, false);
  last_page jsonb := public.read_mobile_sync_logs('FIELD', '2026-12-02', '2026-12-03', 'failed', 99, 20, false);
  exported jsonb := public.read_mobile_sync_logs('Field', '2026-12-02', '2026-12-03', 'failed', 2, 20, true);
begin
  if (first_page->>'total')::integer <> 21 or jsonb_array_length(first_page->'rows') <> 20
    or jsonb_array_length(last_page->'rows') <> 1 or jsonb_array_length(exported->'rows') <> 21
    or (exported->'rows') <> ((first_page->'rows') || (last_page->'rows')) then
    raise exception 'Paging and export did not return the same filtered rows';
  end if;
  if exported->'rows'->0->>'staff_name' <> 'Field Test'
    or exported::text ~ '(profile_id|log_id|b7000000-0000-4000-8000-000000000001)' then
    raise exception 'The export leaked an identifier or omitted the display name';
  end if;
  raise notice 'PASS: audit-only access, field projection, UTC filters, paging and export parity';
end $$;
do $$
declare
  caller integer;
begin
  foreach caller in array array[1, 3, 4] loop
    perform set_config('request.jwt.claims', jsonb_build_object(
      'sub', 'b7000000-0000-4000-8000-00000000000' || caller, 'role', 'authenticated')::text, true);
    begin
      perform public.read_mobile_sync_logs(null, null, null, null, 1, 20, false);
      raise exception 'Wrong role could read the console RPC';
    exception when insufficient_privilege then null;
    end;
    if exists(select entry_id from public.mobile_sync_logs) then
      raise exception 'Wrong role could read sync logs directly';
    end if;
  end loop;
  raise notice 'PASS: field, reports-only and inactive staff rejected';
end $$;
rollback;
