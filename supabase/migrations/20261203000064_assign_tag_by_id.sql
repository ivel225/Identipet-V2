-- ---------------------------------------------------------------------------
-- Link stock tags by permanent tag ID, idempotently for the same animal
-- ---------------------------------------------------------------------------
--
-- Delayed offline links used to target only the printed label. If staff renamed
-- a collar and reused its old label for another collar before the link synced,
-- the delayed link could attach the wrong collar. Linking by permanent tag ID
-- prevents label collisions, and a repeated link of the same active collar to
-- the same animal returns `linked` idempotently without writing a second audit
-- event.

create or replace function public.assign_nfc_tag_by_id_audited(
  p_tag_id uuid,
  p_pet_id uuid,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns table (outcome text, label text)
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_tag_pet uuid;
  v_status public.tag_status;
  v_label text;
begin
  select t.pet_id, t.status, t.label
    into v_tag_pet, v_status, v_label
    from public.nfc_tags t
   where t.id = p_tag_id
   for update;

  if not found then
    return query select 'not_found'::text, null::text;
    return;
  end if;

  if v_tag_pet = p_pet_id then
    if v_status = 'active' then
      return query select 'linked'::text, v_label;
    else
      return query select 'inactive'::text, v_label;
    end if;
    return;
  end if;

  if v_tag_pet is not null then
    return query select 'already_linked'::text, v_label;
    return;
  end if;

  if v_status = 'issued' then
    return query select 'not_verified'::text, v_label;
    return;
  end if;

  if v_status <> 'active' then
    return query select 'inactive'::text, v_label;
    return;
  end if;

  if not exists (
    select 1 from public.pets p where p.id = p_pet_id and p.archived_at is null
  ) then
    return query select 'pet_not_found'::text, v_label;
    return;
  end if;

  if exists (
    select 1
      from public.nfc_tags t
     where t.pet_id = p_pet_id
       and t.status in ('issued', 'active')
  ) then
    return query select 'pet_has_tag'::text, v_label;
    return;
  end if;

  update public.nfc_tags t
     set pet_id = p_pet_id
   where t.id = p_tag_id
     and t.pet_id is null
     and t.status = 'active';

  if not found then
    return query select 'not_found'::text, null::text;
    return;
  end if;

  perform public.record_audit(
    p_action,
    'nfc_tags',
    p_tag_id,
    p_reason,
    coalesce(p_before, '{}'::jsonb) || jsonb_build_object('label', v_label),
    coalesce(p_after, '{}'::jsonb) || jsonb_build_object('label', v_label)
  );

  return query select 'linked'::text, v_label;
end;
$fn$;

comment on function public.assign_nfc_tag_by_id_audited is
  'Links a verified stock tag by its permanent tag id to a live animal with no live tag, idempotently for the same pet, and audits new links in one transaction.';

revoke all on function public.assign_nfc_tag_by_id_audited(uuid, uuid, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.assign_nfc_tag_by_id_audited(uuid, uuid, text, text, jsonb, jsonb)
  to authenticated;
