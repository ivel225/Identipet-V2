begin;

/*
  Pet registration and amendment previously used a table write followed by a
  separate audit RPC. A request failure between those two PostgREST calls could
  therefore leave an animal changed with no explanation in the immutable trail.
  These invoker functions make the row and its audit entry one transaction.

  SECURITY INVOKER is deliberate: `pets_insert` and `pets_update` remain the
  authority for who may create or amend an animal. `record_audit` is the narrow
  definer half, and attributes the event from auth.uid(), not from the caller.
*/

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

comment on function public.create_pet_audited is
  'Creates an animal and writes its audit entry in one transaction. INVOKER rights, so pets_insert decides.';

revoke all on function public.create_pet_audited(
  uuid, text, public.pet_species, text, public.pet_sex, text, date, text,
  public.registration_status, text, text, jsonb, jsonb
) from public, anon;
grant execute on function public.create_pet_audited(
  uuid, text, public.pet_species, text, public.pet_sex, text, date, text,
  public.registration_status, text, text, jsonb, jsonb
) to authenticated;

create or replace function public.update_pet_audited(
  p_id uuid,
  p_base_version integer,
  p_owner_id uuid,
  p_name text,
  p_species public.pet_species,
  p_breed text,
  p_sex public.pet_sex,
  p_color text,
  p_birth_date date,
  p_distinguishing_marks text,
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
  update public.pets p
     set owner_id = p_owner_id,
         name = p_name,
         species = p_species,
         breed = p_breed,
         sex = p_sex,
         color = p_color,
         birth_date = p_birth_date,
         distinguishing_marks = p_distinguishing_marks
   where p.id = p_id
     and p.version = p_base_version;

  if not found then
    return 'missed';
  end if;

  perform public.record_audit(p_action, 'pets', p_id, p_reason, p_before, p_after);
  return 'updated';
end;
$fn$;

comment on function public.update_pet_audited is
  'Updates an animal at the requested version and writes its audit entry in one transaction. INVOKER rights, so pets_update decides.';

revoke all on function public.update_pet_audited(
  uuid, integer, uuid, text, public.pet_species, text, public.pet_sex, text,
  date, text, text, text, jsonb, jsonb
) from public, anon;
grant execute on function public.update_pet_audited(
  uuid, integer, uuid, text, public.pet_species, text, public.pet_sex, text,
  date, text, text, text, jsonb, jsonb
) to authenticated;

commit;
