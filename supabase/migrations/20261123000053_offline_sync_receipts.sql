-- occurred_at remains server transaction time for scan history and entitlement.
-- captured_at is untrusted device time. Legacy scan rows have no capture receipt.
alter table public.scan_events add column captured_at timestamptz;
create unique index scan_events_client_operation_unique
  on public.scan_events (client_operation_id) where client_operation_id is not null;
alter table public.scan_events add constraint scan_events_offline_no_entitlement
  check (
    (source = 'online' and result <> 'unresolved')
    or (source = 'offline_queued' and result in ('unresolved', 'malformed')
        and tag_id is null and pet_id is null and scan_location is null
        and actor_id is not null and client_operation_id is not null and captured_at is not null)
  ) not valid;
-- NOT VALID preserves old history while enforcing the rule on every new row.
drop index public.scan_events_recent_known_idx;
create index scan_events_recent_known_idx
  on public.scan_events (actor_id, pet_id, occurred_at desc)
  where source = 'online' and result = 'known';

create or replace function public.can_view_exact_location(p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    public.is_active_staff()
    and (
      -- Administrators and veterinary staff hold the capability outright.
      public.has_capability('view_exact_location')
      -- Field personnel earn it, per owner, through a recent successful scan
      -- of one of that owner's pets.
      or exists (
        select 1
        from public.scan_events se
        join public.pets p on p.id = se.pet_id
        where se.actor_id = auth.uid()
          and se.source = 'online'
          and se.result = 'known'
          and p.owner_id = p_owner_id
          and se.occurred_at > now() - public.location_scan_window()
      )
    );
$$;

comment on function public.can_view_exact_location is
  'Capability, or a field scan of that owner''s pet within the scan window.';

alter table public.sync_operations
  add column scan_event_id bigint references public.scan_events (id);
comment on column public.sync_operations.processed_at is
  'Original PostgreSQL transaction start time (now()) for a successful apply. The receipt is returned after commit.';

-- Only server functions may create durable receipts.
drop policy sync_operations_enqueue on public.sync_operations;
revoke insert on public.sync_operations from authenticated;

create or replace function public.apply_sync_operation_with_receipt(
  p_client_operation_id uuid,
  p_entity public.sync_entity,
  p_payload jsonb,
  p_captured_at timestamptz,
  p_owner_id uuid default null,
  p_owner_client_operation_id uuid default null
)
returns table (status text, entity_id text, persisted_at timestamptz, reason text, reason_code text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor uuid := auth.uid();
  v_existing public.sync_operations%rowtype;
  v_parent public.sync_operations%rowtype;
  v_scan public.scan_events%rowtype;
  v_owner_id uuid;
  v_new_id uuid;
  v_scan_id bigint;
  v_time timestamptz := now();
  v_lock bigint;
begin
  if not public.is_active_staff() then
    return query select 'rejected', null::text, null::timestamptz, 'Active staff access is required.', 'forbidden';
    return;
  end if;

  if p_client_operation_id is null or p_entity is null or p_captured_at is null
     or jsonb_typeof(p_payload) is distinct from 'object'
     or (p_entity in ('pet_draft', 'household_location') and
         ((p_owner_id is null) = (p_owner_client_operation_id is null)))
     or (p_entity in ('owner_draft', 'scan_event') and
         (p_owner_id is not null or p_owner_client_operation_id is not null))
     or p_owner_client_operation_id = p_client_operation_id then
    return query select 'rejected', null::text, null::timestamptz, 'The operation is invalid.', 'invalid_payload';
    return;
  end if;

  -- A shared transaction lock covers registrations, offline scans and online
  -- scans. Acquire parent/child keys in the same order in every transaction.
  for v_lock in
    select distinct hashtextextended(id::text, 53) as lock_key
      from unnest(array[p_client_operation_id, p_owner_client_operation_id]) as ids(id)
     where id is not null order by lock_key
  loop
    perform pg_advisory_xact_lock(v_lock);
  end loop;

  select * into v_existing from public.sync_operations s
   where s.client_operation_id = p_client_operation_id;
  if found then
    if v_existing.profile_id <> v_actor or v_existing.entity <> p_entity then
      return query select 'rejected', null::text, null::timestamptz, 'This operation ID is unavailable.', 'conflict';
      return;
    end if;
    if v_existing.status = 'applied' and v_existing.processed_at is not null
       and coalesce(v_existing.entity_id::text, v_existing.scan_event_id::text) is not null then
      return query select 'duplicate', coalesce(v_existing.entity_id::text, v_existing.scan_event_id::text),
        v_existing.processed_at, null::text, null::text;
      return;
    end if;
    -- Older callers could enqueue directly. Retry only unfinished rows.
    if v_existing.status not in ('pending', 'processing', 'failed') then
      return query select 'rejected', null::text, null::timestamptz, 'This operation ID is unavailable.', 'conflict';
      return;
    end if;
  end if;

  select * into v_scan from public.scan_events se where se.client_operation_id = p_client_operation_id;
  if found then
    if v_scan.actor_id is distinct from v_actor or p_entity <> 'scan_event' then
      return query select 'rejected', null::text, null::timestamptz, 'This operation ID is unavailable.', 'conflict';
      return;
    end if;
    return query select 'duplicate', v_scan.id::text, v_scan.occurred_at, null::text, null::text;
    return;
  end if;

  if p_entity = 'scan_event' then
    if not coalesce(p_payload->>'method' = 'nfc'
       and p_payload->>'outcome' in ('unresolved_offline', 'malformed'), false)
       or (p_payload - 'method' - 'outcome') <> '{}'::jsonb then
      return query select 'rejected', null::text, null::timestamptz, 'The scan log payload is invalid.', 'invalid_payload';
      return;
    end if;

    insert into public.scan_events (actor_id, source, result, captured_at, occurred_at, client_operation_id)
    values (v_actor, 'offline_queued',
      case when p_payload->>'outcome' = 'malformed' then 'malformed'::public.scan_result
           else 'unresolved'::public.scan_result end,
      p_captured_at, v_time, p_client_operation_id)
    returning id into v_scan_id;
  elsif p_entity in ('owner_draft', 'pet_draft', 'household_location') then
    v_owner_id := p_owner_id;
    if p_owner_client_operation_id is not null then
      select * into v_parent from public.sync_operations s
       where s.client_operation_id = p_owner_client_operation_id
         and s.profile_id = v_actor and s.entity = 'owner_draft';
      if not found then
        return query select 'rejected', null::text, null::timestamptz, 'The household registration could not be found.', 'invalid_reference';
        return;
      end if;
      if v_parent.status in ('pending', 'processing', 'failed') then
        return query select 'failed', null::text, null::timestamptz,
          'Waiting for the household registration.',
          case when v_parent.status = 'failed' then 'parent_retryable' else 'parent_pending' end;
        return;
      end if;
      if v_parent.status = 'applied' and v_parent.processed_at is not null then
        v_owner_id := v_parent.entity_id;
      end if;
    end if;

    if p_entity <> 'owner_draft' and not exists (
      select 1 from public.owners o where o.id = v_owner_id and o.archived_at is null
    ) then
      return query select 'rejected', null::text, null::timestamptz,
        'The household this operation belongs to could not be found on the server.', 'invalid_reference';
      return;
    end if;

    if p_entity = 'owner_draft' then
      insert into public.owners (
        first_name, middle_name, last_name, contact_number, email,
        address_line, barangay_id, registration_status
      )
      values (
        p_payload ->> 'firstName',
        nullif(p_payload ->> 'middleName', ''),
        p_payload ->> 'lastName',
        nullif(p_payload ->> 'contactNumber', ''),
        nullif(p_payload ->> 'email', ''),
        nullif(p_payload ->> 'addressLine', ''),
        nullif(p_payload ->> 'barangayId', '')::uuid,
        'verified'
      )
      returning id into v_new_id;

    elsif p_entity = 'pet_draft' then
      insert into public.pets (
        owner_id, name, species, breed, sex, color, birth_date,
        distinguishing_marks, registration_status
      )
      values (
        v_owner_id,
        p_payload ->> 'name',
        (p_payload ->> 'species')::public.pet_species,
        nullif(p_payload ->> 'breed', ''),
        coalesce((p_payload ->> 'sex')::public.pet_sex, 'unknown'),
        nullif(p_payload ->> 'color', ''),
        nullif(p_payload ->> 'birthDate', '')::date,
        nullif(p_payload ->> 'distinguishingMarks', ''),
        'verified'
      )
      returning id into v_new_id;

    else
      if p_owner_client_operation_id is null
         and not public.can_view_exact_location(v_owner_id) then
        return query select 'rejected', null::text, null::timestamptz,
          'You can record a location for an existing household only after a valid scan of one of their animals.'::text,
          'forbidden'::text;
        return;
      end if;

      perform public.write_household_location(
        v_owner_id,
        (p_payload ->> 'longitude')::double precision,
        (p_payload ->> 'latitude')::double precision,
        nullif(p_payload ->> 'accuracyM', '')::numeric,
        (p_payload ->> 'source')::public.location_source,
        p_captured_at,
        p_already_entitled := (p_owner_client_operation_id is not null),
        p_reason := 'Captured in the field and synced from a device.'
      );

      v_new_id := v_owner_id;
    end if;
  else
    return query select 'rejected', null::text, null::timestamptz, 'This entity cannot be synced.', 'invalid_payload';
    return;
  end if;

  insert into public.sync_operations (
    client_operation_id, profile_id, entity, entity_id, scan_event_id,
    operation, payload, status, processed_at
  )
  values (p_client_operation_id, v_actor, p_entity, v_new_id, v_scan_id,
    'insert', p_payload, 'applied', v_time)
  on conflict (client_operation_id) do update
    set entity_id = excluded.entity_id, scan_event_id = excluded.scan_event_id,
        payload = excluded.payload, status = excluded.status,
        processed_at = excluded.processed_at, error_message = null;

  return query select 'applied', coalesce(v_new_id::text, v_scan_id::text), v_time, null::text, null::text;
exception
  when foreign_key_violation or no_data_found then
    return query select 'rejected', null::text, null::timestamptz, 'A referenced record is unavailable.', 'invalid_reference';
  when insufficient_privilege then
    return query select 'rejected', null::text, null::timestamptz, 'The operation is not permitted.', 'forbidden';
  when unique_violation then
    return query select 'rejected', null::text, null::timestamptz, 'The operation conflicts with an existing record.', 'conflict';
  when check_violation or not_null_violation or data_exception then
    return query select 'rejected', null::text, null::timestamptz, 'The operation payload is invalid.', 'invalid_payload';
end;
$fn$;

revoke all on function public.apply_sync_operation_with_receipt(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid) from public, anon;
grant execute on function public.apply_sync_operation_with_receipt(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid) to authenticated;

-- Preserve the RPC used by previous web builds and legacy SQL callers.
create or replace function public.apply_sync_operation(
  p_client_operation_id uuid,
  p_entity public.sync_entity,
  p_payload jsonb,
  p_captured_at timestamptz,
  p_owner_id uuid default null,
  p_owner_client_operation_id uuid default null
)
returns table (status text, entity_id uuid, reason text)
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
begin
  -- Previous callers were refused with an exception for an inactive account,
  -- and still are: only the receipt RPC answers with a structured `forbidden`.
  if not public.is_active_staff() then
    raise exception 'Active staff access is required.' using errcode = '42501';
  end if;
  if p_entity = 'scan_event' then
    return query select 'rejected', null::uuid, 'Use the receipt RPC for scan events.';
    return;
  end if;
  return query
    select r.status, r.entity_id::uuid, r.reason
      from public.apply_sync_operation_with_receipt(
        p_client_operation_id, p_entity, p_payload, p_captured_at, p_owner_id, p_owner_client_operation_id
      ) r;
end;
$fn$;

create or replace function public.lookup_sync_receipts(p_client_operation_ids uuid[])
returns table (client_operation_id uuid, entity_id text, persisted_at timestamptz, entity public.sync_entity)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  select s.client_operation_id, coalesce(s.entity_id::text, s.scan_event_id::text), s.processed_at, s.entity
    from public.sync_operations s
   where public.is_active_staff() and cardinality(p_client_operation_ids) <= 50
     and s.profile_id = auth.uid() and s.status = 'applied' and s.processed_at is not null
     and coalesce(s.entity_id::text, s.scan_event_id::text) is not null
     and s.client_operation_id = any(p_client_operation_ids)
  union
  select se.client_operation_id, se.id::text, se.occurred_at, 'scan_event'::public.sync_entity
    from public.scan_events se
   where public.is_active_staff() and cardinality(p_client_operation_ids) <= 50
     and se.actor_id = auth.uid() and se.source = 'online'
     and se.client_operation_id = any(p_client_operation_ids);
$fn$;
revoke all on function public.lookup_sync_receipts(uuid[]) from public, anon;
grant execute on function public.lookup_sync_receipts(uuid[]) to authenticated;

-- Resolve current tag state without producing a scan. The legacy resolver and
-- correlated NFC route share this implementation. Only their SQL owners can call it.
create or replace function public.scan_digest_outcome(p_token_hash text)
returns table (result public.scan_result, pet_id uuid)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_tag_status public.tag_status;
  v_pet_id uuid;
  v_result public.scan_result;
  v_row_pet uuid;
begin
  select t.status, t.pet_id into v_tag_status, v_pet_id
    from public.nfc_tags t
   where t.token_hash = p_token_hash;

  if not found then
    v_result := 'unknown';
    v_row_pet := null;

  elsif v_pet_id is null then
    v_result := case when v_tag_status in ('issued', 'active')
                     then 'unassigned'::public.scan_result
                     else 'inactive'::public.scan_result end;
    v_row_pet := null;

  elsif v_tag_status <> 'active' then
    v_result := 'inactive';
    v_row_pet := v_pet_id;

  elsif not exists (
    select 1 from public.pets p where p.id = v_pet_id and p.archived_at is null
  ) then
    v_result := 'unknown';
    v_row_pet := null;

  else
    v_result := 'known';
    v_row_pet := v_pet_id;
  end if;

  return query select v_result, v_row_pet;
end;
$fn$;
revoke all on function public.scan_digest_outcome(text) from public, anon, authenticated;

create or replace function public.resolve_scan(p_token_hash text)
returns table (result public.scan_result, pet_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_result public.scan_result := 'unauthorized';
  v_pet uuid;
begin
  if public.is_active_staff() then
    select o.result, o.pet_id into v_result, v_pet from public.scan_digest_outcome(p_token_hash) o;
  end if;
  insert into public.scan_events (pet_id, actor_id, result, source)
  values (v_pet, auth.uid(), v_result, 'online');
  return query select v_result, v_pet;
end;
$fn$;

create or replace function public.resolve_scan_token_with_receipt(p_token text, p_client_event_id uuid)
returns table (result public.scan_result, pet_id uuid, persisted_at timestamptz)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor uuid := auth.uid();
  v_event public.scan_events%rowtype;
  v_result public.scan_result;
  v_pet uuid;
  v_time timestamptz := now();
  v_budget record;
begin
  if not public.is_active_staff() or p_client_event_id is null then
    return query select 'unauthorized'::public.scan_result, null::uuid, null::timestamptz;
    return;
  end if;

  select * into v_budget from public.rate_limit_consume('scan_backstop', 1, true);
  if not v_budget.allowed then
    if v_budget.is_first_refusal then
      insert into public.scan_events (actor_id, result, source)
      values (v_actor, 'rate_limited', 'online');
    end if;
    return query select 'rate_limited'::public.scan_result, null::uuid, null::timestamptz;
    return;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_client_event_id::text, 53));
  select * into v_event from public.scan_events se where se.client_operation_id = p_client_event_id;
  if (found and v_event.actor_id is distinct from v_actor) or exists (
    select 1 from public.sync_operations s
     where s.client_operation_id = p_client_event_id
       and (s.profile_id <> v_actor or s.entity <> 'scan_event')
  ) then
    return query select 'unauthorized'::public.scan_result, null::uuid, null::timestamptz;
    return;
  end if;

  if p_token is null or length(p_token) > 512 then
    v_result := 'malformed';
  else
    select o.result, o.pet_id into v_result, v_pet
      from public.scan_digest_outcome(encode(sha256(convert_to(p_token, 'UTF8')), 'hex')) o;
  end if;

  if v_event.id is not null then
    -- Replay never makes a fresh scan. Revalidate a historical match so it
    -- cannot report a revoked tag as known or identify a different animal.
    if v_event.source <> 'online'
       or (v_result = 'known' and (v_event.result <> 'known' or v_event.pet_id is distinct from v_pet)) then
      v_result := 'unknown';
      v_pet := null;
    end if;
    return query select v_result, v_pet, v_event.occurred_at;
    return;
  end if;

  insert into public.scan_events (actor_id, pet_id, result, source, occurred_at, client_operation_id)
  values (v_actor, v_pet, v_result, 'online', v_time, p_client_event_id);
  return query select v_result, v_pet, v_time;
end;
$fn$;

revoke all on function public.resolve_scan_token_with_receipt(text, uuid) from public, anon;
grant execute on function public.resolve_scan_token_with_receipt(text, uuid) to authenticated;
