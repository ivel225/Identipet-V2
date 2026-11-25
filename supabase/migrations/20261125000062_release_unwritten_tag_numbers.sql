-- Only a confirmed unwritten reservation gives up its displayed label.
-- Its row, token hash and earlier audit history remain as a retired identity.
alter table public.nfc_tags add column number_released_at timestamptz;
alter table public.nfc_tags drop constraint nfc_tags_stock_has_label;
alter table public.nfc_tags add constraint nfc_tags_stock_has_label
  check (pet_id is not null or label is not null or number_released_at is not null);
alter table public.nfc_tags add constraint nfc_tags_released_number_is_retired
  check (
    number_released_at is null
    or (
      status = 'revoked' and label is null and pet_id is null
      and verified_at is null and replaced_tag_id is null and client_operation_id is null
    )
  );

-- Existing tag-management permissions must not allow direct release (or
-- removal of the marker). The RPC below checks who issued the reservation.
create function public.guard_released_tag_number()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
begin
  if current_user in ('authenticated', 'anon')
     and new.number_released_at is distinct from
       (case when tg_op = 'INSERT' then null else old.number_released_at end) then
    raise exception 'Use the unwritten reservation release to return a number'
      using errcode = '42501';
  end if;
  return new;
end;
$fn$;

revoke all on function public.guard_released_tag_number() from public, anon, authenticated;

create trigger nfc_tags_guard_released_number
  before insert or update of number_released_at on public.nfc_tags
  for each row execute function public.guard_released_tag_number();

-- A tag that was ever scanned may be on a chip, so it keeps its number.
create function public.nfc_tag_was_scanned(p_tag_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select exists (select 1 from public.scan_events s where s.tag_id = p_tag_id)
      or exists (select 1 from public.scan_deferred_identifications d where d.tag_id = p_tag_id);
$fn$;

revoke all on function public.nfc_tag_was_scanned(uuid) from public, anon, authenticated;

-- The historical release is limited to the 16 user-approved removals of
-- 24-25 Nov (Manila time), with the original removal reason, no verification
-- and no scan.
with eligible as (
  select id, label
    from public.nfc_tags
   where label in (
     'CDO-000002', 'CDO-000005', 'CDO-000006', 'CDO-000009',
     'CDO-000012', 'CDO-000013', 'CDO-000014', 'CDO-000015', 'CDO-000016',
     'CDO-000018', 'CDO-000020', 'CDO-000022',
     'CDO-000026', 'CDO-000027', 'CDO-000028', 'CDO-000029'
   )
     and status = 'revoked' and pet_id is null and verified_at is null
     and replaced_tag_id is null and client_operation_id is null
     and revoked_at >= timestamptz '2026-11-24 00:00:00+08'
     and revoked_at < timestamptz '2026-11-26 00:00:00+08'
     and not public.nfc_tag_was_scanned(id)
     and regexp_replace(lower(btrim(revoked_reason)), '[.]$', '') in (
       'reserved during nfc testing, never written',
       'removed from tag storage: reserved during nfc testing, never written'
     )
   for update
), released as (
  update public.nfc_tags t
     set label = null, number_released_at = now()
    from eligible e
   where t.id = e.id
  returning t.id, e.label
)
insert into public.audit_events (action, entity_table, entity_id, reason, before_data, after_data)
select 'tag.label_changed', 'nfc_tags', id, 'Released an approved unwritten test reservation.',
       jsonb_build_object('label', label), '{"label":null}'::jsonb
  from released;

create function public.release_unwritten_tag_number(p_tag_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_label text;
  v_reason constant text := 'Released unused tag reservation before writing.';
begin
  if not public.has_capability('manage_tags') then
    return false;
  end if;

  -- Use the same lock as the number allocator. Keep the reservation locked
  -- from the eligibility check through retirement and audit insertion.
  perform pg_advisory_xact_lock(hashtext('public.next_nfc_tag_label'));
  select label into v_label
    from public.nfc_tags
   where id = p_tag_id and issued_by = auth.uid()
     and status = 'issued' and pet_id is null and verified_at is null
     and replaced_tag_id is null and client_operation_id is null
     and label is not null
   for update;
  if not found or public.nfc_tag_was_scanned(p_tag_id) then
    return false;
  end if;

  update public.nfc_tags
     set status = 'revoked', label = null, number_released_at = now(),
         revoked_at = now(), revoked_by = auth.uid(), revoked_reason = v_reason
   where id = p_tag_id;
  if not found then
    return false;
  end if;

  perform public.record_audit(
    'tag.label_changed', 'nfc_tags', p_tag_id, v_reason,
    jsonb_build_object('label', v_label, 'status', 'issued'),
    '{"label":null,"status":"revoked"}'::jsonb
  );
  return true;
end;
$fn$;

revoke all on function public.release_unwritten_tag_number(uuid) from public, anon;
grant execute on function public.release_unwritten_tag_number(uuid) to authenticated;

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
  v_tag public.nfc_tags%rowtype;
begin
  select t.* into v_tag from public.nfc_tags t where t.id = p_tag_id for update;
  if not found then return 'not_found'; end if;
  if v_tag.pet_id is not null then return 'linked'; end if;
  if v_tag.status <> 'revoked' then return 'not_removed'; end if;
  if v_tag.number_released_at is not null then return 'released'; end if;

  update public.nfc_tags
     set status = case
                    when v_tag.verified_at is not null then 'active'::public.tag_status
                    else 'issued'::public.tag_status
                  end,
         revoked_at = null, revoked_by = null, revoked_reason = null
   where id = p_tag_id;
  if not found then return 'not_found'; end if;

  perform public.record_audit(p_action, 'nfc_tags', p_tag_id, p_reason, p_before, p_after);
  return 'restored';
end;
$fn$;
