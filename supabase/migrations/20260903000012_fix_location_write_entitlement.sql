-- ---------------------------------------------------------------------------
-- Fix: capturing a household's location was blocked for exactly the case it
-- exists to serve.
-- ---------------------------------------------------------------------------
--
-- `capture_household_location` and `apply_sync_operation`'s household_location
-- branch both ran their `update public.owners ...` as SECURITY INVOKER,
-- documented as deliberate: "owners_update should decide whether this person
-- may amend this household." But `owners_update` was written for AMENDING a
-- record — full edit rights, gated on `edit_verified_records` or the row still
-- being draft/pending — and knows nothing about the entitlement this feature
-- actually runs on: `can_view_exact_location`, earned per household by a field
-- officer's recent scan of one of its animals.
--
-- The consequence, found only by calling these functions against a live
-- database as a real field_personnel session: capturing a location for any
-- VERIFIED household — the state most registered households are in — was
-- refused with "That household could not be updated," regardless of a valid
-- scan. `location.ts`'s own comment states the intended rule in so many
-- words — "Capturing is a field task, so Field Personnel may do it — but only
-- for a household they are currently working with" — and the database never
-- implemented it. The application-level check (`mayCapture` in that file, and
-- the equivalent branch in `apply_sync_operation`) is a MIRROR of a rule that
-- the underlying table policy does not have a matching case for, so the
-- mirror said yes and the database said no.
--
-- Nothing in the fixtures backend has this shape at all — it writes a Map
-- entry with no separate authorization layer — so this defect is invisible to
-- every one of the 565 end-to-end tests, which all run on fixtures. It would
-- have shipped, and the first person to find it would have been a field
-- officer standing at a verified household's door.
--
-- ## The fix
--
-- A SECURITY DEFINER function that re-checks the ACTUAL rule —
-- `can_view_exact_location`, nothing else — and writes ONLY the location
-- columns. Both callers now go through it instead of relying on
-- `owners_update`, so the entitlement is enforced in exactly one place rather
-- than duplicated between a Postgres policy that does not know about it and
-- an application check that assumed it did.
--
-- `owners_update` is untouched. It still governs everything else about
-- amending an owner row, and this function cannot be used to reach any column
-- besides the location ones — a scan-based entitlement was never meant to
-- extend to renaming a household or changing its registration status.

create or replace function public.write_household_location(
  p_owner_id    uuid,
  p_longitude   double precision,
  p_latitude    double precision,
  p_accuracy_m  numeric,
  p_source      public.location_source,
  p_consent_at  timestamptz,
  /*
    Set true by exactly one caller, for exactly one reason: a household being
    REGISTERED in the same offline batch as its location has no scan history
    and no capability to check, because it has no animals yet and the person
    recording the point is standing at the door having just created the
    record. `apply_sync_operation` already knows when that is true — a
    `p_owner_client_operation_id` was supplied — and this parameter is how it
    tells this function to skip a check that would otherwise fail a case the
    caller has already, correctly, decided to allow.

    `capture_household_location` never passes it; the web action always
    operates on a household already in the register, never one "just created
    in this same request", so its default of false is always the right value.
  */
  p_already_entitled boolean default false
)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
begin
  /*
    The one rule for everyone else, checked here and nowhere else besides.
    `can_view_exact_location` already covers both ordinary routes to it: the
    capability outright, or a field scan within the window — see migration
    004. Nothing further should be added without updating that function,
    which the read side and this write side now share.
  */
  if not p_already_entitled and not public.can_view_exact_location(p_owner_id) then
    perform public.record_audit(
      'location.write_refused',
      'owners',
      p_owner_id,
      'Caller is not entitled to write this household''s exact location.'
    );
    raise exception 'That household could not be updated.'
      using errcode = 'no_data_found';
  end if;

  update public.owners
     set household_location   = public.make_household_point(p_longitude, p_latitude),
         location_accuracy_m  = p_accuracy_m,
         location_source      = p_source,
         location_consent_at  = p_consent_at,
         -- Capturing is not verifying. Someone holding the capability
         -- confirms the point separately, and a capture must never mark
         -- itself verified.
         location_verified_at = null
   where id = p_owner_id
     and archived_at is null;

  if not found then
    -- "No such household" and "it is archived" collapse into the same
    -- message on purpose — which one it was is not something the caller is
    -- entitled to learn, matching every other refusal on this path.
    raise exception 'That household could not be updated.'
      using errcode = 'no_data_found';
  end if;
end;
$fn$;

comment on function public.write_household_location is
  'The only path that writes household_location. Checks can_view_exact_location itself, in DEFINER, because owners_update does not know that rule.';

revoke all on function
  public.write_household_location(uuid, double precision, double precision, numeric, public.location_source, timestamptz, boolean)
  from public, anon;
grant execute on function
  public.write_household_location(uuid, double precision, double precision, numeric, public.location_source, timestamptz, boolean)
  to authenticated;

-- ---------------------------------------------------------------------------
-- capture_household_location now delegates to it
-- ---------------------------------------------------------------------------
--
-- Same signature, same callers, same audit behaviour from the caller's side
-- — the web action never needed to change. What changed underneath: the
-- write used to depend on `owners_update`, which had no branch for this
-- entitlement at all, so every call from someone without `edit_verified_records`
-- against a non-draft household failed regardless of a valid scan.

create or replace function public.capture_household_location(
  p_owner_id    uuid,
  p_longitude   double precision,
  p_latitude    double precision,
  p_accuracy_m  numeric,
  p_source      public.location_source
)
returns void
language sql
volatile
security invoker
set search_path = public, pg_temp
as $$
  select public.write_household_location(
    p_owner_id, p_longitude, p_latitude, p_accuracy_m, p_source, now()
  );
$$;

comment on function public.capture_household_location is
  'Records a household point. Delegates the entitlement check and the write to write_household_location.';

-- ---------------------------------------------------------------------------
-- apply_sync_operation's household_location branch now delegates too
-- ---------------------------------------------------------------------------
--
-- The inline `update ... where id = v_owner_id` is replaced with the same
-- call `capture_household_location` now makes, passing the DEVICE's captured
-- timestamp for consent rather than `now()` — consent was given in the field,
-- not when the queue happened to drain. The longitude/latitude order still
-- goes through `make_household_point` inside `write_household_location`, so
-- it is not restated a third time.
--
-- The entitlement branch just above this block (rejecting a household with
-- no `p_owner_client_operation_id` and no `can_view_exact_location`) is now
-- REDUNDANT with the check `write_household_location` performs itself, and is
-- kept anyway: it produces the specific "you can record a location... only
-- after a valid scan" message this function has always given, distinct from
-- write_household_location's generic "could not be updated." Removing it
-- would trade a precise refusal for a vaguer one for no other benefit.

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
        p_already_entitled := (p_owner_client_operation_id is not null)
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

-- ---------------------------------------------------------------------------
-- A separate, smaller mistake found while reading this function's history
-- ---------------------------------------------------------------------------
--
-- Migration 004's revoke block for `capture_household_location` ends:
--
--   revoke all on function
--     public.capture_household_location(...)
--     from public, anon;
--   grant execute on function public.get_household_location(uuid) to authenticated;
--
-- That last line grants `get_household_location`, not `capture_household_location` --
-- a copy-paste slip. It caused no live failure: this Supabase project's own
-- bootstrap grants EXECUTE on new functions to `authenticated` by default, so
-- the intended access existed anyway, confirmed directly against the running
-- database (`has_function_privilege('authenticated', ..., 'EXECUTE')` = true).
--
-- Restated explicitly rather than left to that default, which is a property
-- of THIS Supabase project's bootstrapping and not of PostgreSQL generally --
-- a fresh database without it would silently have no staff able to capture a
-- location at all, and nothing here would say why.
grant execute on function
  public.capture_household_location(uuid, double precision, double precision, numeric, public.location_source)
  to authenticated;
