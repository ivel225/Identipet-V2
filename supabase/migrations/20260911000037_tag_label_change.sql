-- ---------------------------------------------------------------------------
-- A generated tag ID can be changed by hand
-- ---------------------------------------------------------------------------
--
-- Migration 036 generates every tag's ID. Staff asked to be able to change
-- one: collars arrive pre-printed with a supplier's number, or a desk already
-- numbers its stock its own way, and the ID is only useful if it is the one on
-- the plastic.
--
-- The rules that made the ID trustworthy still hold:
--
--   * the format CHECK from migration 035 still decides what an ID may look
--     like, and the caller normalises to upper case first;
--   * `nfc_tags_label_unique` still means no two tags share an ID — a taken
--     ID is answered `taken`, not raised, so the caller can say so;
--   * only a tag still in service can be renamed. A replaced or deactivated
--     tag's ID is part of the history an audit entry already points at.
--
-- The chip is untouched: the ID was never written to it.

create or replace function public.rename_nfc_tag_label_audited(
  p_tag_id uuid,
  p_label text,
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
declare
  v_status public.tag_status;
  v_current text;
begin
  select t.status, t.label into v_status, v_current
    from public.nfc_tags t
   where t.id = p_tag_id;

  if not found then
    return 'not_found';
  end if;
  if v_status not in ('issued', 'active') then
    return 'inactive';
  end if;
  if v_current is not distinct from p_label then
    return 'unchanged';
  end if;

  begin
    update public.nfc_tags t
       set label = p_label
     where t.id = p_tag_id
       and t.status in ('issued', 'active');
  exception when unique_violation then
    return 'taken';
  end;

  -- Visible but not writable by this caller: RLS decided, and the entry must
  -- not claim a change that did not happen.
  if not found then
    return 'not_found';
  end if;

  perform public.record_audit(p_action, 'nfc_tags', p_tag_id, p_reason, p_before, p_after);
  return 'renamed';
end;
$fn$;

comment on function public.rename_nfc_tag_label_audited is
  'Changes the printed ID of a tag still in service, refusing one already taken, and audits it in one transaction.';

revoke all on function public.rename_nfc_tag_label_audited(uuid, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.rename_nfc_tag_label_audited(uuid, text, text, text, jsonb, jsonb)
  to authenticated;
