-- ============================================================================
-- IdentiPet — Migration 033
-- Keep a household location write and its redacted audit entry atomic.
--
-- The browser action and offline sync path both call write_household_location.
-- Their old TypeScript audit call was a second round trip, so a successful
-- point update could survive a failed audit insert. The function below owns
-- both halves in one PostgreSQL transaction and records only the fact/source
-- of the location change, never coordinates.
--
-- The reason travels with it. Before this function owned the entry, `apply.ts`
-- wrote "Captured in the field and synced from a device." for a synced point,
-- and moving the entry here first dropped that: the trail stopped saying a
-- household's point came from a phone in the field. `apply_sync_operation` is
-- redefined below only to pass it; `sync.db.spec.ts` asserts it, and
-- `location-audit-reason.test.ts` keeps the SQL literal equal to the
-- TypeScript constant the fixtures backend uses.
-- ============================================================================

-- `p_reason` is a NEW parameter, so this is a new signature rather than a
-- replacement. The seven-argument version from migration 012 has to go first:
-- left in place, a seven-argument call would match both it and this one through
-- the default, and PostgreSQL refuses an ambiguous call outright. Every caller
-- still resolves -- `capture_household_location` passes six and gets no reason,
-- which is right for a point recorded at a desk.
drop function if exists public.write_household_location(
  uuid, double precision, double precision, numeric, public.location_source, timestamptz, boolean
);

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
begin
  if not p_already_entitled and not public.can_view_exact_location(p_owner_id) then
    perform public.record_audit(
      'location.write_refused',
      'owners',
      p_owner_id,
      'Caller is not entitled to write this household''s exact location.'
    );
    raise exception 'That household could not be updated.' using errcode = 'no_data_found';
  end if;

  select household_location is not null
    into v_had_location
    from public.owners
   where id = p_owner_id
     and archived_at is null
   for update;

  if not found then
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

revoke all on function public.write_household_location(
  uuid, double precision, double precision, numeric, public.location_source, timestamptz, boolean, text
) from public, anon;
grant execute on function public.write_household_location(
  uuid, double precision, double precision, numeric, public.location_source, timestamptz, boolean, text
) to authenticated;

-- ---------------------------------------------------------------------------
-- apply_sync_operation, redefined only to say where a synced point came from
-- ---------------------------------------------------------------------------
--
-- Copied from migration 012 with ONE change: the location branch passes
-- `p_reason` to `write_household_location`. That call happens inside the
-- database, where no TypeScript value can reach it, so the sentence is a SQL
-- literal here and `SYNCED_LOCATION_REASON` in `lib/location/access.ts` for the
-- fixtures backend. `location-audit-reason.test.ts` keeps the two identical.
--
-- Everything else in this function is exactly as migration 012 left it,
-- including the precise refusal ahead of the delegated entitlement check.

create or replace function public.apply_sync_operation(
  p_client_operation_id        uuid,
  p_entity                     public.sync_entity,
  p_payload                    jsonb,
  p_captured_at                timestamptz,
  p_owner_id                   uuid default null,
  p_owner_client_operation_id  uuid default null
)
returns table (status text, entity_id uuid, reason text)
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_existing  public.sync_operations%rowtype;
  v_owner_id  uuid;
  v_new_id    uuid;
begin
  select * into v_existing
    from public.sync_operations
   where client_operation_id = p_client_operation_id;

  if found then
    return query select 'duplicate'::text, v_existing.entity_id, null::text;
    return;
  end if;

  if p_entity <> 'owner_draft' then
    if p_owner_client_operation_id is not null then
      select s.entity_id into v_owner_id
        from public.sync_operations s
       where s.client_operation_id = p_owner_client_operation_id;
    else
      v_owner_id := p_owner_id;
    end if;

    if v_owner_id is null then
      return query select
        'rejected'::text,
        null::uuid,
        'The household this belongs to has not reached the server. Send the household registration in the same batch, before anything that references it.'::text;
      return;
    end if;

    if not exists (
      select 1 from public.owners o where o.id = v_owner_id and o.archived_at is null
    ) then
      return query select
        'rejected'::text,
        null::uuid,
        (case p_entity
           when 'pet_draft' then 'The owner this pet belongs to could not be found on the server.'
           else 'The household this location belongs to could not be found on the server.'
         end)::text;
      return;
    end if;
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
      'draft'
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
      'draft'
    )
    returning id into v_new_id;

  else
    /*
      This is the ONE call site that may ever pass `p_already_entitled :=
      true`, and it is true precisely when this location belongs to a
      household this same device just registered — an owner_draft earlier in
      the batch, resolved through `p_owner_client_operation_id`. That
      household has no scan history and no capability to check, because it
      has no animals yet.

      For an EXISTING household this stays false, and `write_household_location`
      performs its own `can_view_exact_location` check — but that produces
      only a generic "could not be updated." The block below asks the SAME
      question first, purely for the specific sentence a device can act on:
      "scan one of their animals first," rather than a refusal with no next
      step attached. Both checks call the same function underneath, so they
      cannot disagree about WHETHER the caller is entitled — only about how
      much is said when they are not.
    */
    if p_owner_client_operation_id is null
       and not public.can_view_exact_location(v_owner_id) then
      return query select
        'rejected'::text,
        null::uuid,
        'You can record a location for an existing household only after a valid scan of one of their animals.'::text;
      return;
    end if;

    begin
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
    exception when others then
      return query select
        'rejected'::text,
        null::uuid,
        'That household could not be updated.'::text;
      return;
    end;

    v_new_id := v_owner_id;
  end if;

  insert into public.sync_operations (
    client_operation_id, profile_id, entity, entity_id,
    operation, payload, status, processed_at
  )
  values (
    p_client_operation_id,
    auth.uid(),
    p_entity,
    v_new_id,
    'insert',
    p_payload,
    'applied',
    now()
  );

  return query select 'applied'::text, v_new_id, null::text;
end;
$fn$;

comment on function public.apply_sync_operation is
  'Applies one queued offline operation and its ledger row in one transaction. The location branch delegates its write to write_household_location.';

revoke all on function
  public.apply_sync_operation(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid)
  from public, anon;
grant execute on function
  public.apply_sync_operation(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid)
  to authenticated;
