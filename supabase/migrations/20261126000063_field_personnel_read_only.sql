-- Record registration is a write permission. Field staff can read exact
-- locations by default; that permission never authorizes a location write.
insert into public.role_default_capabilities (role, capability) values
  ('administrator', 'register_records'),
  ('veterinary_staff', 'register_records'),
  ('field_personnel', 'view_exact_location');

drop policy owners_insert on public.owners;
create policy owners_insert on public.owners
  for insert to authenticated
  with check (
    (select public.has_capability('register_records'))
    and registration_status = 'verified'
  );

drop policy pets_insert on public.pets;
create policy pets_insert on public.pets
  for insert to authenticated
  with check (
    (select public.has_capability('register_records'))
    and registration_status = 'verified'
    and photo_path is null
    and photo_thumb_path is null
  );

-- Include legacy non-verified records in the read-only rule.
alter policy owners_update on public.owners
  using ((select public.has_capability('edit_verified_records')))
  with check ((select public.has_capability('edit_verified_records')));
alter policy pets_update on public.pets
  using ((select public.has_capability('edit_verified_records')))
  with check ((select public.has_capability('edit_verified_records')));

create or replace function public.create_owner_audited(
  p_first_name text,
  p_middle_name text,
  p_last_name text,
  p_contact_number text,
  p_email text,
  p_address_line text,
  p_barangay_id uuid,
  p_registration_status public.registration_status,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
begin
  if not public.has_capability('register_records') then
    raise exception 'You do not have permission to register owners or pets.' using errcode = '42501';
  end if;

  insert into public.owners (
    first_name,
    middle_name,
    last_name,
    contact_number,
    email,
    address_line,
    barangay_id,
    registration_status
  )
  values (
    p_first_name,
    p_middle_name,
    p_last_name,
    p_contact_number,
    p_email,
    p_address_line,
    p_barangay_id,
    p_registration_status
  )
  returning id into v_id;

  perform public.record_audit(p_action, 'owners', v_id, p_reason, p_before, p_after);
  return v_id;
end;
$fn$;

create or replace function public.create_pet_audited(
  p_owner_id uuid,
  p_name text,
  p_species public.pet_species,
  p_breed text,
  p_sex public.pet_sex,
  p_color text,
  p_birth_date date,
  p_distinguishing_marks text,
  p_registration_status public.registration_status,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
begin
  if not public.has_capability('register_records') then
    raise exception 'You do not have permission to register owners or pets.' using errcode = '42501';
  end if;

  insert into public.pets (
    owner_id,
    name,
    species,
    breed,
    sex,
    color,
    birth_date,
    distinguishing_marks,
    registration_status
  )
  values (
    p_owner_id,
    p_name,
    p_species,
    p_breed,
    p_sex,
    p_color,
    p_birth_date,
    p_distinguishing_marks,
    p_registration_status
  )
  returning id into v_id;

  perform public.record_audit(p_action, 'pets', v_id, p_reason, p_before, p_after);
  return v_id;
end;
$fn$;

create or replace function public.register_offline_nfc_tag_audited(
  p_client_operation_id uuid,
  p_token_hash text,
  p_proposed_label text,
  p_confirmed boolean,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns table (tag_id uuid, label text, renumbered boolean, replayed boolean, status text)
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
  v_label text;
  v_existing_hash text;
  v_status public.tag_status;
  v_proposed text := upper(btrim(coalesce(p_proposed_label, '')));
begin
  if not public.has_capability('register_records') then
    raise exception 'You do not have permission to register owners or pets.' using errcode = '42501';
  end if;

  if not public.has_capability('manage_tags') then
    raise exception 'You do not have permission to manage collar tags.' using errcode = '42501';
  end if;

  if p_client_operation_id is null then
    raise exception 'An offline numbering needs its operation id.' using errcode = '22023';
  end if;

  -- The same lock next_nfc_tag_label takes: whoever holds it decides a number.
  perform pg_advisory_xact_lock(hashtext('public.next_nfc_tag_label'));

  -- A retry: the first attempt already registered this tag. Only a true retry
  -- — the same chip code — gets that answer; the same operation id carrying a
  -- different code is a broken client, refused rather than mapped onto a tag
  -- whose chip it does not hold.
  select t.id, t.label, t.token_hash, t.status into v_id, v_label, v_existing_hash, v_status
    from public.nfc_tags t
   where t.client_operation_id = p_client_operation_id;
  if found then
    if v_existing_hash is distinct from p_token_hash then
      raise exception 'That offline numbering was already registered with a different chip.'
        using errcode = '23505';
    end if;
    /*
      A phone may sync a tag between writing it and reading it back, so the
      first registration says unconfirmed. When the read-back follows, it is
      sent as this same operation again: that upgrades the tag, as confirming
      it online would, and nothing else about it changes.
    */
    if p_confirmed and v_status = 'issued' then
      update public.nfc_tags t
         set status = 'active', verified_at = now(), verified_by = auth.uid()
       where t.id = v_id;
      v_status := 'active';
      perform public.record_audit(
        'tag.verified', 'nfc_tags', v_id, null,
        jsonb_build_object('status', 'issued'),
        jsonb_build_object('status', 'active', 'numbered_offline', true)
      );
    end if;
    return query select v_id, v_label, v_label is distinct from v_proposed, true, v_status::text;
    return;
  end if;

  if exists (select 1 from public.nfc_tags t where t.token_hash = p_token_hash) then
    raise exception 'That chip code is already registered.' using errcode = '23505';
  end if;

  -- Keep the proposed ID when it is well formed and nobody has it; otherwise
  -- the next free number. First to sync wins.
  if v_proposed ~ '^[A-Z0-9][A-Z0-9-]*$'
     and length(v_proposed) <= 24
     and not exists (select 1 from public.nfc_tags t where t.label = v_proposed) then
    v_label := v_proposed;
  else
    v_label := public.next_nfc_tag_label();
  end if;

  insert into public.nfc_tags
    (pet_id, token_hash, status, issued_by, label, client_operation_id, verified_at, verified_by)
  values (
    null,
    p_token_hash,
    case when p_confirmed then 'active'::public.tag_status else 'issued'::public.tag_status end,
    auth.uid(),
    v_label,
    p_client_operation_id,
    case when p_confirmed then now() end,
    case when p_confirmed then auth.uid() end
  )
  returning id, nfc_tags.status into v_id, v_status;

  perform public.record_audit(
    p_action, 'nfc_tags', v_id, p_reason, p_before,
    coalesce(p_after, '{}'::jsonb) || jsonb_build_object(
      'label', v_label,
      'proposed_label', nullif(v_proposed, ''),
      'renumbered', v_label is distinct from v_proposed,
      'numbered_offline', true
    )
  );

  return query select v_id, v_label, v_label is distinct from v_proposed, false, v_status::text;
end;
$fn$;

create or replace function public.write_household_location(
  p_owner_id uuid,
  p_longitude double precision,
  p_latitude double precision,
  p_accuracy_m numeric,
  p_source public.location_source,
  p_consent_at timestamptz,
  p_already_entitled boolean default false,
  p_reason text default null
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_had_location boolean;
  v_created_by   uuid;
  v_entitled     boolean;
begin
  if not public.has_capability('edit_verified_records') and
     not (coalesce(p_already_entitled, false) and public.has_capability('register_records')) then
    raise exception 'You do not have permission to change household locations.' using errcode = '42501';
  end if;

  /*
    Lock the household first and decide on what the lock shows. Deciding
    before the lock would let two concurrent "first point" requests both see
    no point on file, and the second would then overwrite the first.
  */
  select household_location is not null, created_by
    into v_had_location, v_created_by
    from public.owners
   where id = p_owner_id
     and archived_at is null
   for update;

  if not found then
    raise exception 'That household could not be updated.' using errcode = 'no_data_found';
  end if;

  /*
    `p_already_entitled` is now only a request to use the "I registered this
    household" route. It is honoured only for the household's recorded
    creator, and only for its FIRST point: a household registered offline
    whose location arrives in a later sync (an interrupted batch) still gets
    it, but the route can never overwrite a point that is already on file.
    `created_by` cannot be rewritten by a caller (see owners_guard_location
    below).
  */
  v_entitled := (
    public.has_capability('edit_verified_records') and public.can_view_exact_location(p_owner_id)
  ) or (
    coalesce(p_already_entitled, false)
    and public.has_capability('register_records')
    and v_created_by = auth.uid()
    and not v_had_location
  );

  if v_entitled is not true then
    perform public.record_audit(
      'location.write_refused',
      'owners',
      p_owner_id,
      'Caller is not entitled to write this household''s exact location.'
    );
    raise exception 'That household could not be updated.' using errcode = 'no_data_found';
  end if;

  update public.owners
     set household_location = public.make_household_point(p_longitude, p_latitude),
         location_accuracy_m = p_accuracy_m,
         location_source = p_source,
         location_consent_at = p_consent_at,
         location_verified_at = null
   where id = p_owner_id;

  perform public.record_audit(
    case when v_had_location then 'location.updated' else 'location.captured' end,
    'owners',
    p_owner_id,
    p_reason,
    jsonb_build_object('householdLocation', case when v_had_location then 'recorded' else null end),
    jsonb_build_object(
      'householdLocation', 'recorded',
      'locationSource', p_source::text,
      'accuracyM', 'recorded'
    )
  );
end;
$fn$;

-- The online registration form also uses this wrapper for its first point.
-- The writer checks the creator and whether a point exists under the row lock.
create or replace function public.capture_household_location(
  p_owner_id uuid,
  p_longitude double precision,
  p_latitude double precision,
  p_accuracy_m numeric,
  p_source public.location_source
)
returns void
language sql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
  select public.write_household_location(
    p_owner_id, p_longitude, p_latitude, p_accuracy_m, p_source, now(),
    p_already_entitled := true
  );
$fn$;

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

  -- Replay receipts already committed by this actor before checking write access.
  -- Refuse new work before looking up its parent, so a blocked child cannot
  -- be mistaken for a retryable dependency.
  if (p_entity in ('owner_draft', 'pet_draft')
      or (p_entity = 'household_location' and p_owner_client_operation_id is not null))
     and not public.has_capability('register_records') then
    return query select 'rejected', null::text, null::timestamptz,
      'You do not have permission to register owners or pets.', 'forbidden';
    return;
  end if;
  if p_entity = 'household_location' and p_owner_client_operation_id is null
     and not public.has_capability('edit_verified_records') then
    return query select 'rejected', null::text, null::timestamptz,
      'You do not have permission to change household locations.', 'forbidden';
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

-- V2 delegates registration and location sync to the receipt RPC above.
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
    select o.archived_at, o.version,
      jsonb_build_object('firstName', o.first_name, 'middleName', o.middle_name,
        'lastName', o.last_name, 'barangayId', o.barangay_id)
      into v_archived_at, v_version, v_before
      from public.owners o where o.id = p_target_id for update;
  else
    select p.archived_at, p.version,
      jsonb_build_object('name', p.name, 'species', p.species, 'sex', p.sex, 'breed', p.breed,
        'color', p.color, 'distinguishingMarks', p.distinguishing_marks)
      into v_archived_at, v_version, v_before
      from public.pets p where p.id = p_target_id for update;
  end if;

  -- Same rules as the live endpoints and owners_update / pets_update policies.
  if not public.has_capability('edit_verified_records') then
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

create or replace function public.link_pet_photo(
  p_pet_id uuid,
  p_photo_path text
)
returns table (status text, updated_at timestamptz, previous_photo_path text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_previous text;
  v_updated timestamptz;
begin
  if not public.has_capability('edit_verified_records') then
    return query select 'forbidden', null::timestamptz, null::text;
    return;
  end if;

  select p.photo_path into v_previous from public.pets p
   where p.id = p_pet_id and p.archived_at is null for update;
  if not found then
    return query select 'not_found', null::timestamptz, null::text;
    return;
  end if;

  if p_photo_path is not null and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'pet-photos' and o.name = p_photo_path
      and o.owner_id is null
      and o.user_metadata ->> 'sanitizedUploader' = auth.uid()::text
    for update
  ) then
    return query select 'not_found', null::timestamptz, null::text;
    return;
  end if;

  update public.pets p set photo_path = p_photo_path
    where p.id = p_pet_id returning p.updated_at into v_updated;
  perform public.record_audit(
    'pet.updated', 'pets', p_pet_id,
    case
      when p_photo_path is null then 'Identification photograph removed.'
      when v_previous is null then 'Identification photograph added.'
      else 'Identification photograph replaced.'
    end,
    jsonb_build_object('photoPath', v_previous), jsonb_build_object('photoPath', p_photo_path)
  );
  return query select 'linked', v_updated, v_previous;
exception when unique_violation then
  return query select 'conflict', null::timestamptz, null::text;
end;
$fn$;
