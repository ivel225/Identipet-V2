-- ---------------------------------------------------------------------------
-- Applying one queued offline operation, atomically
-- ---------------------------------------------------------------------------
--
-- A phone on a failing network cannot tell "the request never arrived" from
-- "the reply never came back". It must retry, and it will sometimes retry an
-- operation the server already committed. `sync_operations.client_operation_id`
-- is UNIQUE precisely so that a replay is a no-op rather than a second
-- household.
--
-- ## Why this is one function rather than statements composed in TypeScript
--
-- The ledger row and the record it accounts for have to land together. Compose
-- them over PostgREST and there are two failure modes, both of which lose the
-- guarantee the ledger exists to provide:
--
--   * Ledger first, then the write. A crash in between leaves a row claiming an
--     operation was applied when nothing was. Every retry then answers
--     `duplicate` for a household that does not exist, and a capture nobody can
--     repeat is lost silently.
--
--   * Write first, then the ledger. A crash in between leaves an unaccounted
--     record, and the retry creates a second one. That is exactly the duplicate
--     the whole design is built to prevent.
--
-- Inside one function they are one transaction: either both are there or
-- neither is, and a retry after a crash re-runs cleanly.
--
-- ## Why SECURITY INVOKER
--
-- Every policy still applies. `owners_insert` decides whether this person may
-- create a household, `pets_insert` whether they may register an animal, and
-- `owners_update` whether they may amend one. A DEFINER function here would be
-- a hole straight through the policy matrix, reachable from a phone.
--
-- The audit entry is deliberately NOT written here. `record_audit` is called
-- from the application for every other mutation, and a second audit path that
-- only offline work travels would be a second thing to keep in step.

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
  -- ---- The idempotency check. Everything depends on this happening first. ---
  select * into v_existing
    from public.sync_operations
   where client_operation_id = p_client_operation_id;

  if found then
    /*
      Only applied operations are ever recorded, mirroring the in-memory
      ledger the fixture backend keeps: a rejection or a transient failure
      leaves no row, so the device is free to retry and have it actually run.
    */
    return query select 'duplicate'::text, v_existing.entity_id, null::text;
    return;
  end if;

  -- ---- Resolve the household this operation belongs to ----------------------
  if p_entity <> 'owner_draft' then
    if p_owner_client_operation_id is not null then
      /*
        Resolving through the ledger is what lets a device register a household
        and its animals in one visit with no signal: the pet names the
        owner_draft OPERATION, not an id it cannot know yet. It works for an
        owner_draft earlier in this same batch and for one applied days ago,
        because both left the same row behind.
      */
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

  -- ---- Apply ----------------------------------------------------------------
  if p_entity = 'owner_draft' then
    /*
      `draft`, always. Field captures are reviewed by somebody holding the
      amend capability before they become verified records, and a queued phone
      submission must not be able to skip that step by asking for a different
      status. `full_name` is generated and must not be written.
    */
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
      Who may record a household's coordinates.

      The web action requires either the capability or exact-location access
      earned by scanning one of that household's animals. That rule cannot
      apply to a household being REGISTERED in the field: it has no animals
      yet, so there is nothing to scan, and the person recording the point is
      standing at the door having just created the record.

      So a location attached to a household this same device created is allowed
      on that basis. A location attached to an EXISTING household goes through
      `can_view_exact_location`, which is the same gate as the web action and
      already covers the capability.
    */
    if p_owner_client_operation_id is null
       and not public.can_view_exact_location(v_owner_id) then
      return query select
        'rejected'::text,
        null::uuid,
        'You can record a location for an existing household only after a valid scan of one of their animals.'::text;
      return;
    end if;

    /*
      The update is written here rather than delegated to
      `capture_household_location` for one reason: consent was given in the
      field, at `p_captured_at`, not when the queue happened to drain, and that
      function stamps `now()`. The part that is genuinely easy to get wrong —
      the longitude/latitude order — still goes through `make_household_point`,
      so it is not restated anywhere new.
    */
    update public.owners
       set household_location   = public.make_household_point(
             (p_payload ->> 'longitude')::double precision,
             (p_payload ->> 'latitude')::double precision
           ),
           location_accuracy_m  = nullif(p_payload ->> 'accuracyM', '')::numeric,
           location_source      = (p_payload ->> 'source')::public.location_source,
           location_consent_at  = p_captured_at,
           -- Capturing is not verifying. Someone holding the capability
           -- confirms the point separately.
           location_verified_at = null
     where id = v_owner_id
       and archived_at is null;

    if not found then
      -- The policy refused it. Not distinguished from "no such household":
      -- which one it was is not something the caller is entitled to learn.
      return query select
        'rejected'::text,
        null::uuid,
        'That household could not be updated.'::text;
      return;
    end if;

    v_new_id := v_owner_id;
  end if;

  -- ---- Record it, in the same transaction as the work -----------------------
  /*
    `operation` is 'insert' for all three, and `base_version` stays null.

    Every operation the current contract can queue is a first capture: a new
    household, a new animal, or a household point that did not exist when the
    device went offline. None of them carries a version the device read
    beforehand, so there is nothing honest to put in `base_version`, and
    `sync_update_requires_base_version` is what stops a later release from
    queueing a genuine edit without one.
  */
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
  'Applies one queued offline operation and its ledger row in one transaction.';

/*
  The ledger row is written by the function above, not by the client directly.

  `sync_operations_enqueue` already allows an authenticated insert, which is
  what makes the INVOKER function work. Nothing revokes it, because the policy
  pins `profile_id = auth.uid()` — a device cannot write a ledger entry
  attributed to somebody else, whichever path it takes.
*/
revoke all on function
  public.apply_sync_operation(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid)
  from public, anon;
grant execute on function
  public.apply_sync_operation(uuid, public.sync_entity, jsonb, timestamptz, uuid, uuid)
  to authenticated;
