-- ===========================================================================
-- Every record is verified on save.
--
-- Owners and pets carried a registration status — draft, pending, verified,
-- rejected — for a two-step workflow: somebody enters a record, somebody else
-- confirms it. The confirming step was never built. Nothing in either app, no
-- action, route or function, ever moved a record to verified or rejected, so
-- every real record sat at draft or pending for good and the dashboard's
-- "awaiting check" count could only grow.
--
-- The office has decided against the two-step workflow: a record is the
-- register's record the moment it is saved. So:
--
--   1. new records default to 'verified';
--   2. any active member of staff may create one, and only as 'verified' —
--      the insert policies used to let field personnel create drafts only;
--   3. phone captures (apply_sync_operation) are created 'verified', not
--      'draft';
--   4. existing draft and pending records become verified, each with an
--      audit entry saying it was this migration and why, so the trail shows
--      the change rather than records that appear to have always been so.
--
-- What deliberately does NOT change: the update policies. Amending a verified
-- record still needs `edit_verified_records`. With every record verified, that
-- means field personnel can no longer amend a record after saving it — the
-- trade the office accepted. The enum keeps its four values; removing values
-- from a Postgres enum means rebuilding every column that uses it, and the
-- unused ones cost nothing.
-- ===========================================================================

-- 1. New records.
alter table public.owners alter column registration_status set default 'verified';
alter table public.pets alter column registration_status set default 'verified';

-- 2. Who may create one, and as what.
drop policy if exists owners_insert on public.owners;
create policy owners_insert on public.owners
  for insert to authenticated
  with check (
    public.is_active_staff()
    and registration_status = 'verified'
  );

drop policy if exists pets_insert on public.pets;
create policy pets_insert on public.pets
  for insert to authenticated
  with check (
    public.is_active_staff()
    and registration_status = 'verified'
  );

-- 3. Phone captures. Migration 033's definition, with 'draft' now 'verified'.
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


-- 4. Existing records, each change recorded.
with changed as (
  update public.owners o
     set registration_status = 'verified'
    from (
      select id, registration_status as was
        from public.owners
       where registration_status in ('draft', 'pending')
    ) before
   where o.id = before.id
  returning o.id, before.was
)
insert into public.audit_events (action, entity_table, entity_id, reason, before_data, after_data)
select
  'owner.verified',
  'owners',
  changed.id,
  'Registration statuses retired: every record is verified on save (migration 044).',
  jsonb_build_object('registrationStatus', changed.was),
  jsonb_build_object('registrationStatus', 'verified')
from changed;

with changed as (
  update public.pets p
     set registration_status = 'verified'
    from (
      select id, registration_status as was
        from public.pets
       where registration_status in ('draft', 'pending')
    ) before
   where p.id = before.id
  returning p.id, before.was
)
insert into public.audit_events (action, entity_table, entity_id, reason, before_data, after_data)
select
  'pet.verified',
  'pets',
  changed.id,
  'Registration statuses retired: every record is verified on save (migration 044).',
  jsonb_build_object('registrationStatus', changed.was),
  jsonb_build_object('registrationStatus', 'verified')
from changed;
