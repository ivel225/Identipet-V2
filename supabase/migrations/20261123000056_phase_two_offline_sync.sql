alter type public.sync_entity add value 'pet_update';
alter type public.sync_entity add value 'owner_update';
alter type public.sync_entity add value 'pet_archive';
alter type public.sync_entity add value 'owner_archive';

alter table public.sync_operations
  add column applied_version integer check (applied_version >= 1);

-- Identification is separate from scan evidence. Never persist the digest.
create table public.scan_deferred_identifications (
  scan_event_id bigint primary key references public.scan_events(id),
  result public.scan_result not null check (result in ('known', 'unknown', 'inactive', 'unassigned')),
  tag_id uuid references public.nfc_tags(id),
  pet_id uuid references public.pets(id),
  tag_status public.tag_status,
  tag_label text,
  revoked_reason text,
  identified_at timestamptz not null default now(),
  check (result <> 'known' or pet_id is not null)
);

alter table public.scan_deferred_identifications enable row level security;
revoke all on public.scan_deferred_identifications from public, anon, authenticated;
grant select on public.scan_deferred_identifications to authenticated;
create policy scan_deferred_identifications_read on public.scan_deferred_identifications
  for select to authenticated using (
    exists (select 1 from public.scan_events e where e.id = scan_event_id)
  );
-- The subquery is evaluated under scan_events_read. No client write policy.

-- Keep the v1 SQL API and its receipt shape callable by older builds.
create or replace function public.apply_sync_operation_v2(
  p_client_operation_id uuid,
  p_entity public.sync_entity,
  p_payload jsonb,
  p_captured_at timestamptz,
  p_owner_id uuid default null,
  p_owner_client_operation_id uuid default null,
  p_target_id uuid default null,
  p_base_version integer default null
)
returns table (
  status text, entity_id text, persisted_at timestamptz, reason text, reason_code text,
  version integer, current_version integer, identification jsonb
)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor uuid := auth.uid();
  v_existing public.sync_operations%rowtype;
  v_kind text := p_entity::text;
  v_is_record boolean := v_kind in ('pet_update', 'owner_update', 'pet_archive', 'owner_archive');
  v_archive boolean := v_kind in ('pet_archive', 'owner_archive');
  v_owner boolean := v_kind in ('owner_update', 'owner_archive');
  v_time timestamptz := now();
  v_digest text;
  v_legacy record;
  v_before jsonb;
  v_after jsonb;
  v_patch jsonb;
  v_fields text[];
  v_audit_reason text;
  v_status public.registration_status;
  v_archived_at timestamptz;
  v_version integer;
  v_new_version integer;
begin
  if not public.is_active_staff() then
    return query select 'rejected', null::text, null::timestamptz,
      'Active staff access is required.', 'forbidden', null::integer, null::integer, null::jsonb;
    return;
  end if;

  if p_client_operation_id is null or p_captured_at is null or p_entity is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (v_is_record and (p_target_id is null or coalesce(p_base_version, 0) < 1
       or p_owner_id is not null or p_owner_client_operation_id is not null))
     or (not v_is_record and (p_target_id is not null or p_base_version is not null)) then
    return query select 'rejected', null::text, null::timestamptz,
      'The operation is invalid.', 'invalid_payload', null::integer, null::integer, null::jsonb;
    return;
  end if;

  if not v_is_record then
    if v_kind = 'scan_event' and p_payload ? 'tokenDigest' then
      v_digest := p_payload->>'tokenDigest';
      if p_payload->>'outcome' is distinct from 'unresolved_offline'
         or p_payload->>'method' is distinct from 'nfc'
         or p_owner_id is not null or p_owner_client_operation_id is not null
         or jsonb_typeof(p_payload->'tokenDigest') is distinct from 'string'
         or v_digest !~ '^[0-9a-f]{64}$'
         or p_payload - 'tokenDigest' - 'method' - 'outcome' <> '{}'::jsonb then
        return query select 'rejected', null::text, null::timestamptz,
          'The scan log payload is invalid.', 'invalid_payload', null::integer, null::integer, null::jsonb;
        return;
      end if;
      -- Match the online lock order: spend budget before the operation lock.
      if not exists (select 1 from public.sync_operations s where s.client_operation_id = p_client_operation_id
                      and s.status not in ('pending', 'processing', 'failed'))
         and not exists (select 1 from public.scan_events e where e.client_operation_id = p_client_operation_id)
      then
        if not (select b.allowed from public.rate_limit_consume('scan_backstop', 1, true) b) then
          return query select 'failed', null::text, null::timestamptz,
            'Too many scans. The queue will retry automatically.', 'rate_limited', null::integer, null::integer, null::jsonb;
          return;
        end if;
      end if;
    end if;

    select * into v_legacy from public.apply_sync_operation_with_receipt(
      p_client_operation_id, p_entity,
      case when v_kind = 'scan_event' then p_payload - 'tokenDigest' else p_payload end,
      p_captured_at, p_owner_id, p_owner_client_operation_id
    );
    if v_kind = 'scan_event' and v_digest is not null and v_legacy.status = 'applied' then
      insert into public.scan_deferred_identifications (
        scan_event_id, result, tag_id, pet_id, tag_status, tag_label, revoked_reason
      )
      select v_legacy.entity_id::bigint, o.result,
        case when o.result <> 'unknown' then t.id end, o.pet_id,
        case when o.result in ('inactive', 'unassigned') then t.status end,
        case when o.result = 'unassigned' then t.label end,
        case when o.result = 'inactive' then t.revoked_reason end
      from public.scan_digest_outcome(v_digest) o
      left join public.nfc_tags t on t.token_hash = v_digest;
    end if;

    return query select v_legacy.status, v_legacy.entity_id, v_legacy.persisted_at,
      v_legacy.reason, v_legacy.reason_code, null::integer, null::integer,
      case when v_kind = 'scan_event' and v_legacy.status in ('applied', 'duplicate') then
        (select to_jsonb(d) - 'scan_event_id' - 'tag_id' - 'identified_at'
         from public.scan_deferred_identifications d where d.scan_event_id = v_legacy.entity_id::bigint)
      end;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_client_operation_id::text, 53));
  select * into v_existing from public.sync_operations s where s.client_operation_id = p_client_operation_id;
  if found then
    if v_existing.profile_id = v_actor and v_existing.entity = p_entity
       and v_existing.status = 'applied' and v_existing.applied_version is not null then
      return query select 'duplicate', v_existing.entity_id::text, v_existing.processed_at,
        null::text, null::text, v_existing.applied_version, null::integer, null::jsonb;
    else
      return query select 'rejected', null::text, null::timestamptz,
        'This operation ID is unavailable.', 'conflict', null::integer, null::integer, null::jsonb;
    end if;
    return;
  end if;
  if exists (select 1 from public.scan_events e where e.client_operation_id = p_client_operation_id) then
    return query select 'rejected', null::text, null::timestamptz,
      'This operation ID is unavailable.', 'conflict', null::integer, null::integer, null::jsonb;
    return;
  end if;

  v_fields := case
    when v_archive then array['reason']
    when v_owner then array['firstName', 'middleName', 'lastName', 'barangayId']
    else array['name', 'species', 'sex', 'breed', 'color', 'distinguishingMarks']
  end;
  if (not v_archive and p_payload = '{}'::jsonb) or exists (
    select 1 from jsonb_each(p_payload) f(key, value)
     where f.key <> all(v_fields)
        or jsonb_typeof(f.value) not in ('string', 'null')
        or (f.key in ('firstName', 'lastName', 'name', 'species', 'sex')
            and coalesce(btrim(f.value #>> '{}'), '') = '')
        or length(btrim(f.value #>> '{}')) > case f.key
          when 'reason' then 500 when 'distinguishingMarks' then 2000 else 80 end
  ) then
    return query select 'rejected', null::text, null::timestamptz,
      'The operation payload is invalid.', 'invalid_payload', null::integer, null::integer, null::jsonb;
    return;
  end if;
  select coalesce(jsonb_object_agg(f.key, nullif(btrim(f.value), '')), '{}'::jsonb)
    into v_patch from jsonb_each_text(p_payload) f(key, value);
  if v_owner and v_patch->>'barangayId' is not null then
    v_patch := jsonb_set(v_patch, '{barangayId}', to_jsonb((v_patch->>'barangayId')::uuid));
  end if;

  if v_owner then
    select o.registration_status, o.archived_at, o.version,
      jsonb_build_object('firstName', o.first_name, 'middleName', o.middle_name,
        'lastName', o.last_name, 'barangayId', o.barangay_id)
      into v_status, v_archived_at, v_version, v_before
      from public.owners o where o.id = p_target_id for update;
  else
    select p.registration_status, p.archived_at, p.version,
      jsonb_build_object('name', p.name, 'species', p.species, 'sex', p.sex, 'breed', p.breed,
        'color', p.color, 'distinguishingMarks', p.distinguishing_marks)
      into v_status, v_archived_at, v_version, v_before
      from public.pets p where p.id = p_target_id for update;
  end if;

  -- Same rules as the live endpoints and owners_update / pets_update policies.
  if (v_archive or v_status not in ('draft', 'pending')) and not public.has_capability('edit_verified_records') then
    return query select 'rejected', null::text, null::timestamptz,
      'You do not have permission to change this record.', 'forbidden', null::integer, null::integer, null::jsonb;
    return;
  end if;
  if v_version is null or v_archived_at is not null then
    return query select 'rejected', null::text, null::timestamptz,
      'That record no longer exists or is archived.', 'invalid_reference', null::integer, null::integer, null::jsonb;
    return;
  end if;
  if v_version <> p_base_version then
    return query select 'rejected', null::text, null::timestamptz,
      'The record has changed since it was saved on this device.', 'conflict', null::integer, v_version, null::jsonb;
    return;
  end if;
  if v_archive and v_owner and exists (
    select 1 from public.pets p where p.owner_id = p_target_id and p.archived_at is null
  ) then
    return query select 'rejected', null::text, null::timestamptz,
      'This household still has registered animals. Archive or reassign them first.',
      'conflict', null::integer, null::integer, null::jsonb;
    return;
  end if;

  if v_archive then
    v_audit_reason := v_patch->>'reason';
    if v_owner then
      update public.owners o set archived_at = v_time, archive_reason = v_audit_reason
        where o.id = p_target_id returning o.version into v_new_version;
    else
      update public.pets p set archived_at = v_time, archive_reason = v_audit_reason
        where p.id = p_target_id returning p.version into v_new_version;
    end if;
    v_before := '{"archivedAt":null}'::jsonb;
    v_after := '{"archivedAt":"archived"}'::jsonb;
  else
    v_after := v_before || v_patch;
    if v_owner then
      update public.owners o set first_name = v_after->>'firstName', middle_name = v_after->>'middleName',
        last_name = v_after->>'lastName', barangay_id = (v_after->>'barangayId')::uuid
        where o.id = p_target_id returning o.version into v_new_version;
    else
      update public.pets p set name = v_after->>'name', species = (v_after->>'species')::public.pet_species,
        sex = (v_after->>'sex')::public.pet_sex, breed = v_after->>'breed', color = v_after->>'color',
        distinguishing_marks = v_after->>'distinguishingMarks'
        where p.id = p_target_id returning p.version into v_new_version;
    end if;

    -- Match the online audit: markings are described by length and never
    -- copied as free text into the audit trail.
    select jsonb_object_agg(f.key, case
        when f.key = 'distinguishingMarks' and jsonb_typeof(f.value) = 'string'
          then to_jsonb(length(f.value #>> '{}')::text || ' characters')
        else f.value end),
      jsonb_object_agg(f.key, case
        when f.key = 'distinguishingMarks' and jsonb_typeof(v_after->f.key) = 'string'
          then to_jsonb(length(v_after->>f.key)::text || ' characters')
        else v_after->f.key end)
      into v_before, v_after
      from jsonb_each(v_before) f where f.value is distinct from v_after->f.key;
  end if;

  perform public.record_audit(
    case v_kind
      when 'pet_update' then 'pet.updated'
      when 'owner_update' then 'owner.updated'
      when 'pet_archive' then 'pet.archived'
      else 'owner.archived'
    end,
    case when v_owner then 'owners' else 'pets' end,
    p_target_id, v_audit_reason, v_before, v_after
  );
  insert into public.sync_operations (
    client_operation_id, profile_id, entity, entity_id, operation, payload,
    base_version, applied_version, status, processed_at
  ) values (
    p_client_operation_id, v_actor, p_entity, p_target_id, 'update', '{}'::jsonb,
    p_base_version, v_new_version, 'applied', v_time
  );
  return query select 'applied', p_target_id::text, v_time, null::text, null::text,
    v_new_version, null::integer, null::jsonb;
exception
  when foreign_key_violation or no_data_found then
    return query select 'rejected', null::text, null::timestamptz,
      'A referenced record is unavailable.', 'invalid_reference', null::integer, null::integer, null::jsonb;
  when insufficient_privilege then
    return query select 'rejected', null::text, null::timestamptz,
      'The operation is not permitted.', 'forbidden', null::integer, null::integer, null::jsonb;
  when unique_violation then
    return query select 'rejected', null::text, null::timestamptz,
      'The operation conflicts with an existing record.', 'conflict', null::integer, null::integer, null::jsonb;
  when check_violation or not_null_violation or data_exception then
    return query select 'rejected', null::text, null::timestamptz,
      'The operation payload is invalid.', 'invalid_payload', null::integer, null::integer, null::jsonb;
end;
$fn$;
revoke all on function public.apply_sync_operation_v2(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid, uuid, integer) from public, anon;
grant execute on function public.apply_sync_operation_v2(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid, uuid, integer) to authenticated;

create or replace function public.lookup_sync_receipts_v2(p_client_operation_ids uuid[])
returns table (
  client_operation_id uuid, entity_id text, persisted_at timestamptz, entity public.sync_entity,
  version integer, identification jsonb
)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  select r.client_operation_id, r.entity_id, r.persisted_at, r.entity, s.applied_version,
    to_jsonb(d) - 'scan_event_id' - 'tag_id' - 'identified_at'
  from public.lookup_sync_receipts(p_client_operation_ids) r
  left join public.sync_operations s on s.client_operation_id = r.client_operation_id
    and s.profile_id = auth.uid() and s.entity = r.entity
  left join public.scan_deferred_identifications d on d.scan_event_id = s.scan_event_id;
$fn$;
revoke all on function public.lookup_sync_receipts_v2(uuid[]) from public, anon;
grant execute on function public.lookup_sync_receipts_v2(uuid[]) to authenticated;
