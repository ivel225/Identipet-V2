-- ---------------------------------------------------------------------------
-- Household writes and their audit entries commit together
-- ---------------------------------------------------------------------------

/*
  A household is operationally important enough that a create or amendment
  without an audit entry is not a recoverable success. PostgREST gives each
  request its own transaction, so the former "write, then record_audit" path
  could split on a transient second-request failure. These invoker functions
  put both statements in PostgreSQL's one transaction instead.

  SECURITY INVOKER is deliberate. The existing owners_insert and owners_update
  policies still decide which authenticated caller may create a status or amend
  a row. record_audit is the small definer half and gets attribution from
  auth.uid(), never from the application-supplied fixture actor.
*/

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

comment on function public.create_owner_audited is
  'Creates a household and writes its audit entry in one transaction. INVOKER rights, so owners_insert decides.';

revoke all on function public.create_owner_audited(
  text, text, text, text, text, text, uuid, public.registration_status, text, text, jsonb, jsonb
) from public, anon;
grant execute on function public.create_owner_audited(
  text, text, text, text, text, text, uuid, public.registration_status, text, text, jsonb, jsonb
) to authenticated;

create or replace function public.update_owner_audited(
  p_id uuid,
  p_base_version integer,
  p_first_name text,
  p_middle_name text,
  p_last_name text,
  p_contact_number text,
  p_email text,
  p_address_line text,
  p_barangay_id uuid,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns text
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  update public.owners
     set first_name = p_first_name,
         middle_name = p_middle_name,
         last_name = p_last_name,
         contact_number = p_contact_number,
         email = p_email,
         address_line = p_address_line,
         barangay_id = p_barangay_id
   where id = p_id
     and version = p_base_version;

  if not found then
    return 'missed';
  end if;

  perform public.record_audit(p_action, 'owners', p_id, p_reason, p_before, p_after);
  return 'updated';
end;
$fn$;

comment on function public.update_owner_audited is
  'Updates a household at the requested version and writes its audit entry in one transaction. INVOKER rights, so owners_update decides.';

revoke all on function public.update_owner_audited(
  uuid, integer, text, text, text, text, text, text, uuid, text, text, jsonb, jsonb
) from public, anon;
grant execute on function public.update_owner_audited(
  uuid, integer, text, text, text, text, text, text, uuid, text, text, jsonb, jsonb
) to authenticated;
