-- ---------------------------------------------------------------------------
-- A pet's collar comes from Tag Storage, including its replacement
-- ---------------------------------------------------------------------------
--
-- Staff asked that assigning or replacing a pet's tag always use a tag from
-- storage — chosen from the list or typed by its ID — and that the pet record
-- stop minting codes of its own. New codes are now only ever created by
-- scanning a blank tag, so every collar on an animal has been written and read
-- back before it got there.
--
-- Assigning already exists (`assign_nfc_tag_audited`, migration 036). This is
-- replacing: retire the animal's current tag and put a stock tag in its place,
-- as ONE operation, for the reason migration 004 gave for the original
-- replace — the one-live-tag index means linking first would violate it, and
-- retiring without linking would leave an animal with no tag and no record of
-- why.
--
-- The old tag is RETIRED (`replaced`), never returned to storage. A collar taken
-- off one animal must not quietly end up on another, and a scan of it should
-- keep saying it was replaced.
--
-- Answers with what happened; the audit entry is written only for `replaced`:
--
--   * `not_found`       no such current tag, or this caller may not change it
--   * `old_inactive`    the current tag is already retired, or is stock
--   * `stock_not_found` no tag carries that ID
--   * `same_tag`        the ID is the animal's own current tag
--   * `already_linked`  that tag belongs to an animal
--   * `not_verified`    that tag was never scanned back
--   * `stock_inactive`  that tag has been replaced or deactivated
--   * `replaced`        done; the new tag points back at the old one

create or replace function public.replace_nfc_tag_with_stock_audited(
  p_old_tag_id uuid,
  p_label text,
  p_replacement_reason text,
  p_action text,
  p_audit_reason text,
  p_before jsonb,
  p_after jsonb
)
returns text
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_pet_id       uuid;
  v_old_status   public.tag_status;
  v_stock_id     uuid;
  v_stock_pet    uuid;
  v_stock_status public.tag_status;
begin
  select t.pet_id, t.status into v_pet_id, v_old_status
    from public.nfc_tags t
   where t.id = p_old_tag_id
     for update;

  if not found then
    return 'not_found';
  end if;
  if v_pet_id is null or v_old_status not in ('issued', 'active') then
    return 'old_inactive';
  end if;

  select t.id, t.pet_id, t.status into v_stock_id, v_stock_pet, v_stock_status
    from public.nfc_tags t
   where t.label = p_label
     for update;

  if not found then
    return 'stock_not_found';
  end if;
  if v_stock_id = p_old_tag_id then
    return 'same_tag';
  end if;
  if v_stock_pet is not null then
    return 'already_linked';
  end if;
  if v_stock_status = 'issued' then
    return 'not_verified';
  end if;
  if v_stock_status <> 'active' then
    return 'stock_inactive';
  end if;

  -- Retire first, so the one-live-tag index is never momentarily violated.
  update public.nfc_tags
     set status = 'replaced',
         revoked_at = now(),
         revoked_by = auth.uid(),
         revoked_reason = p_replacement_reason
   where id = p_old_tag_id
     and status in ('issued', 'active');

  if not found then
    return 'not_found';
  end if;

  update public.nfc_tags
     set pet_id = v_pet_id,
         replaced_tag_id = p_old_tag_id
   where id = v_stock_id
     and pet_id is null
     and status = 'active';

  /*
    Both rows were locked above, so this cannot have lost a race — but if it
    ever matches nothing, raising takes the retirement back with it rather than
    leaving an animal with a retired tag and no new one.
  */
  if not found then
    raise exception 'The storage tag changed during the replacement.'
      using errcode = 'serialization_failure';
  end if;

  perform public.record_audit(
    p_action, 'nfc_tags', p_old_tag_id, p_audit_reason, p_before, p_after
  );
  return 'replaced';
end;
$fn$;

comment on function public.replace_nfc_tag_with_stock_audited is
  'Retires a pet''s tag and links a verified storage tag in its place, audited, in one transaction.';

revoke all on function public.replace_nfc_tag_with_stock_audited(uuid, text, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.replace_nfc_tag_with_stock_audited(uuid, text, text, text, text, jsonb, jsonb)
  to authenticated;
