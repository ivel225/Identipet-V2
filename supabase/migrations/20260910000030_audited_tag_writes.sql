begin;

/*
  A tag write and its audit event are one fact. Keeping them in separate
  PostgREST calls made the collar state durable before its explanation; a
  transient failure of record_audit then left an active, replaced, or revoked
  tag with only an AUDIT-GAP log line. These SECURITY INVOKER functions retain
  nfc_tags_manage as the authorization boundary and call the narrow audit
  function in the same transaction.
*/

create or replace function public.issue_nfc_tag_audited(
  p_pet_id uuid,
  p_token_hash text,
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
  v_tag_id uuid;
begin
  insert into public.nfc_tags (pet_id, token_hash, status, issued_by)
  values (p_pet_id, p_token_hash, 'issued', auth.uid())
  returning id into v_tag_id;

  perform public.record_audit(p_action, 'nfc_tags', v_tag_id, p_reason, p_before, p_after);
  return v_tag_id;
end;
$fn$;

create or replace function public.verify_nfc_tag_audited(
  p_tag_id uuid,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  update public.nfc_tags
     set status = 'active', verified_at = now(), verified_by = auth.uid()
   where id = p_tag_id
     and status = 'issued';

  if not found then
    return false;
  end if;

  perform public.record_audit(p_action, 'nfc_tags', p_tag_id, p_reason, p_before, p_after);
  return true;
end;
$fn$;

create or replace function public.replace_nfc_tag_audited(
  p_old_tag_id uuid,
  p_new_token_hash text,
  p_replacement_reason text,
  p_action text,
  p_audit_reason text,
  p_before jsonb,
  p_after jsonb
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_pet_id uuid;
  v_new_tag_id uuid;
begin
  update public.nfc_tags
     set status = 'replaced',
         revoked_at = now(),
         revoked_by = auth.uid(),
         revoked_reason = p_replacement_reason
   where id = p_old_tag_id
     and status in ('issued', 'active')
  returning pet_id into v_pet_id;

  if v_pet_id is null then
    raise exception 'That tag cannot be replaced.' using errcode = 'no_data_found';
  end if;

  insert into public.nfc_tags (pet_id, token_hash, status, issued_by, replaced_tag_id)
  values (v_pet_id, p_new_token_hash, 'issued', auth.uid(), p_old_tag_id)
  returning id into v_new_tag_id;

  perform public.record_audit(
    p_action, 'nfc_tags', p_old_tag_id, p_audit_reason, p_before, p_after
  );
  return v_new_tag_id;
end;
$fn$;

create or replace function public.deactivate_nfc_tag_audited(
  p_tag_id uuid,
  p_revocation_reason text,
  p_action text,
  p_audit_reason text,
  p_before jsonb,
  p_after jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  update public.nfc_tags
     set status = 'revoked',
         revoked_at = now(),
         revoked_by = auth.uid(),
         revoked_reason = p_revocation_reason
   where id = p_tag_id
     and status in ('issued', 'active');

  if not found then
    return false;
  end if;

  perform public.record_audit(
    p_action, 'nfc_tags', p_tag_id, p_audit_reason, p_before, p_after
  );
  return true;
end;
$fn$;

revoke all on function public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb)
  to authenticated;

revoke all on function public.verify_nfc_tag_audited(uuid, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.verify_nfc_tag_audited(uuid, text, text, jsonb, jsonb)
  to authenticated;

revoke all on function public.replace_nfc_tag_audited(uuid, text, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.replace_nfc_tag_audited(uuid, text, text, text, text, jsonb, jsonb)
  to authenticated;

revoke all on function public.deactivate_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.deactivate_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb)
  to authenticated;

commit;
