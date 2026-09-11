begin;

/* Keep clinical record changes and their redacted audit explanation together. */
create or replace function public.create_vaccination_audited(
  p_pet_id uuid, p_vaccine_name text, p_date_administered date, p_next_due_date date,
  p_dose text, p_manufacturer text, p_batch_lot text, p_administered_by text,
  p_facility text, p_notes text, p_action text, p_reason text, p_before jsonb, p_after jsonb
)
returns uuid language plpgsql security invoker set search_path = public, pg_temp
as $fn$
declare v_id uuid;
begin
  insert into public.vaccination_records (
    pet_id, vaccine_name, date_administered, next_due_date, dose, manufacturer,
    batch_lot, administered_by, facility, notes
  ) values (
    p_pet_id, p_vaccine_name, p_date_administered, p_next_due_date, p_dose, p_manufacturer,
    p_batch_lot, p_administered_by, p_facility, p_notes
  ) returning id into v_id;
  perform public.record_audit(p_action, 'vaccination_records', v_id, p_reason, p_before, p_after);
  return v_id;
end;
$fn$;

revoke all on function public.create_vaccination_audited(
  uuid, text, date, date, text, text, text, text, text, text, text, text, jsonb, jsonb
) from public, anon;
grant execute on function public.create_vaccination_audited(
  uuid, text, date, date, text, text, text, text, text, text, text, text, jsonb, jsonb
) to authenticated;

create or replace function public.correct_vaccination_audited(
  p_original_id uuid, p_reason text, p_vaccine_name text, p_date_administered date,
  p_next_due_date date, p_dose text, p_manufacturer text, p_batch_lot text,
  p_administered_by text, p_facility text, p_notes text, p_action text,
  p_audit_reason text, p_before jsonb, p_after jsonb
)
returns uuid language plpgsql volatile security invoker set search_path = public, pg_temp
as $fn$
declare v_pet_id uuid; v_new_id uuid;
begin
  update public.vaccination_records
     set archived_at = now(), archived_by = auth.uid(), archive_reason = p_reason
   where id = p_original_id and archived_at is null
  returning pet_id into v_pet_id;
  if v_pet_id is null then
    raise exception 'That vaccination record cannot be corrected.' using errcode = 'no_data_found';
  end if;

  insert into public.vaccination_records (
    pet_id, vaccine_name, date_administered, next_due_date, dose, manufacturer,
    batch_lot, administered_by, facility, notes, corrected_from_id, correction_reason,
    created_by, updated_by
  ) values (
    v_pet_id, p_vaccine_name, p_date_administered, p_next_due_date, p_dose, p_manufacturer,
    p_batch_lot, p_administered_by, p_facility, p_notes, p_original_id, p_reason,
    auth.uid(), auth.uid()
  ) returning id into v_new_id;

  perform public.record_audit(
    p_action, 'vaccination_records', p_original_id, p_audit_reason, p_before, p_after
  );
  return v_new_id;
end;
$fn$;

revoke all on function public.correct_vaccination_audited(
  uuid, text, text, date, date, text, text, text, text, text, text, text, text, jsonb, jsonb
) from public, anon;
grant execute on function public.correct_vaccination_audited(
  uuid, text, text, date, date, text, text, text, text, text, text, text, text, jsonb, jsonb
) to authenticated;

commit;
