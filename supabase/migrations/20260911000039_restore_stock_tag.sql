-- ---------------------------------------------------------------------------
-- A tag removed from storage can be restored
-- ---------------------------------------------------------------------------
--
-- Removing a tag from storage deactivates it; nothing is deleted. Staff asked
-- to recycle a tag removed by mistake. This is the audited correction:
--
--   * only a tag that was never on a pet (`pet_id is null`). A collar retired
--     from an animal — replaced or deactivated — is that animal's history, and
--     restoring it would make a retired collar answer scans again;
--   * only a tag that is `revoked`. Anything else is still in service;
--   * it keeps its ID and token hash, because the chip is untouched, and goes
--     back to `active` if it had been read back (`verified_at` is kept) or to
--     `issued` if it never was — so the read-back rule still decides linking;
--   * `revoked_at`, `revoked_by` and `revoked_reason` are cleared together, as
--     `nfc_tags_revocation_coherent` requires. The removal stays in the audit
--     log, and this restore is written beside it in the same transaction.

create or replace function public.restore_stock_tag_audited(
  p_tag_id uuid,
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
  v_pet_id uuid;
  v_status public.tag_status;
begin
  select t.pet_id, t.status into v_pet_id, v_status
    from public.nfc_tags t
   where t.id = p_tag_id
     for update;

  if not found then
    return 'not_found';
  end if;
  if v_pet_id is not null then
    return 'linked';
  end if;
  if v_status <> 'revoked' then
    return 'not_removed';
  end if;

  update public.nfc_tags t
     set status = case
                    when t.verified_at is not null then 'active'::public.tag_status
                    else 'issued'::public.tag_status
                  end,
         revoked_at = null,
         revoked_by = null,
         revoked_reason = null
   where t.id = p_tag_id
     and t.pet_id is null
     and t.status = 'revoked';

  -- Visible but not writable by this caller: RLS decided, and the entry must
  -- not claim a change that did not happen.
  if not found then
    return 'not_found';
  end if;

  perform public.record_audit(p_action, 'nfc_tags', p_tag_id, p_reason, p_before, p_after);
  return 'restored';
end;
$fn$;

comment on function public.restore_stock_tag_audited is
  'Returns a tag removed from storage (never on a pet) to storage with its ID and code, and audits it in one transaction.';

revoke all on function public.restore_stock_tag_audited(uuid, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.restore_stock_tag_audited(uuid, text, text, jsonb, jsonb)
  to authenticated;
