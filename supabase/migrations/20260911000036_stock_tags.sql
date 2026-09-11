-- ---------------------------------------------------------------------------
-- Stock tags: IDs the register hands out, tags written before they have a pet
-- ---------------------------------------------------------------------------
--
-- Staff asked for a blank tag to be given an ID the moment it is scanned, with
-- nothing typed and nothing else asked, and to link it to an animal later from
-- that animal's record. A bag of tags becomes numbered stock in one pass at a
-- desk, and a collar is matched to a dog when the dog is in front of somebody.
--
-- ## What that changes
--
--   * `nfc_tags.pet_id` becomes nullable. A tag with no pet is STOCK, and stock
--     must carry an ID, or nobody could ever say which tag to link.
--   * IDs are generated here, `CDO-000001` upward, from a sequence. Two clerks
--     issuing at once get different numbers; a number somebody typed into the
--     earlier free-text label is skipped rather than collided with.
--   * Every newly issued tag gets an ID, stock or not, including replacements.
--   * A scan of stock reads `unassigned`: it names the ID and nothing else.
--   * Linking goes through `assign_nfc_tag_audited`, and only for a tag that
--     has been scanned back (`active`). A number typed from a label that never
--     reached a chip must not become an animal's collar.
--
-- ## What does NOT change
--
-- The chip still carries only `identipet:v1:<128 random bits>`, stored as a
-- hash. The ID is not on the chip and never resolves a scan by itself; a
-- sequential number is the easiest thing in the world to guess.
--
-- `unassigned` names no pet, so it cannot become the `known` scan that
-- `can_view_exact_location` looks for.

alter type public.scan_result add value if not exists 'unassigned';

alter table public.nfc_tags alter column pet_id drop not null;

alter table public.nfc_tags
  add constraint nfc_tags_stock_has_label
  check (pet_id is not null or label is not null);

create sequence if not exists public.nfc_tag_label_seq;

grant usage, select on sequence public.nfc_tag_label_seq to authenticated;

/**
 * The next free tag ID.
 *
 * The loop only ever turns more than once where a number was typed by hand
 * under migration 035. The unique index, not this check, is what makes the
 * answer true under concurrency; the check is what keeps the common case from
 * failing at all.
 */
create or replace function public.next_nfc_tag_label()
returns text
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_label text;
begin
  loop
    v_label := 'CDO-' || lpad(nextval('public.nfc_tag_label_seq')::text, 6, '0');
    exit when not exists (select 1 from public.nfc_tags t where t.label = v_label);
  end loop;
  return v_label;
end;
$fn$;

revoke all on function public.next_nfc_tag_label() from public, anon;
grant execute on function public.next_nfc_tag_label() to authenticated;

/*
  Issuing, with a generated ID and, now, optionally no pet.

  The label is added to the AFTER snapshot here, which is a deliberate
  exception to "the caller passes both snapshots": the number does not exist
  until this line runs, and an audit entry for a new collar that does not say
  which collar would be the one field nobody could reconstruct later.
*/
drop function if exists public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb, text);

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
  v_label text := public.next_nfc_tag_label();
begin
  insert into public.nfc_tags (pet_id, token_hash, status, issued_by, label)
  values (p_pet_id, p_token_hash, 'issued', auth.uid(), v_label)
  returning id into v_tag_id;

  perform public.record_audit(
    p_action, 'nfc_tags', v_tag_id, p_reason, p_before,
    coalesce(p_after, '{}'::jsonb) || jsonb_build_object('label', v_label)
  );
  return v_tag_id;
end;
$fn$;

comment on function public.issue_nfc_tag_audited is
  'Issues a tag with a generated ID, for a pet or as unassigned stock, and writes its audit entry in one transaction.';

revoke all on function public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb)
  to authenticated;

/*
  Replacing, now also giving the new collar its own ID. Same signature as
  migration 030, so its grants stand.
*/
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

  if not found then
    raise exception 'That tag cannot be replaced.' using errcode = 'no_data_found';
  end if;

  insert into public.nfc_tags (pet_id, token_hash, status, issued_by, replaced_tag_id, label)
  values (v_pet_id, p_new_token_hash, 'issued', auth.uid(), p_old_tag_id, public.next_nfc_tag_label())
  returning id into v_new_tag_id;

  perform public.record_audit(
    p_action, 'nfc_tags', p_old_tag_id, p_audit_reason, p_before, p_after
  );
  return v_new_tag_id;
end;
$fn$;

/**
 * Link a stock tag, by its ID, to an animal.
 *
 * Answers with what happened, one word per sentence the caller will say, and
 * writes the audit entry only for `linked`:
 *
 *   * `not_found`      no tag carries that ID, or this caller may not change it
 *   * `already_linked` it belongs to an animal already
 *   * `not_verified`   issued but never scanned back — it may not be on a chip
 *   * `inactive`       replaced or deactivated
 *   * `pet_not_found`  no live animal with that id
 *   * `pet_has_tag`    the animal already holds a live tag
 *   * `linked`         done
 *
 * The one-live-tag index still has the last word: two clerks linking two tags
 * to one animal at once cannot both succeed, whatever the checks above saw.
 */
create or replace function public.assign_nfc_tag_audited(
  p_label text,
  p_pet_id uuid,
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
  v_tag_id uuid;
  v_tag_pet uuid;
  v_status public.tag_status;
begin
  select t.id, t.pet_id, t.status into v_tag_id, v_tag_pet, v_status
    from public.nfc_tags t
   where t.label = p_label;

  if not found then
    return 'not_found';
  end if;
  if v_tag_pet is not null then
    return 'already_linked';
  end if;
  if v_status = 'issued' then
    return 'not_verified';
  end if;
  if v_status <> 'active' then
    return 'inactive';
  end if;
  if not exists (
    select 1 from public.pets p where p.id = p_pet_id and p.archived_at is null
  ) then
    return 'pet_not_found';
  end if;
  if exists (
    select 1 from public.nfc_tags t
     where t.pet_id = p_pet_id and t.status in ('issued', 'active')
  ) then
    return 'pet_has_tag';
  end if;

  update public.nfc_tags t
     set pet_id = p_pet_id
   where t.id = v_tag_id
     and t.pet_id is null
     and t.status = 'active';

  if not found then
    return 'not_found';
  end if;

  perform public.record_audit(p_action, 'nfc_tags', v_tag_id, p_reason, p_before, p_after);
  return 'linked';
end;
$fn$;

comment on function public.assign_nfc_tag_audited is
  'Links a verified stock tag, by its ID, to a live animal with no live tag, and audits it in one transaction.';

revoke all on function public.assign_nfc_tag_audited(text, uuid, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.assign_nfc_tag_audited(text, uuid, text, text, jsonb, jsonb)
  to authenticated;

/*
  Resolving a scan, now with stock. Same signature as migration 010, so its
  grants stand. The new branch comes before the status check: stock that is
  issued or active reads `unassigned`, retired stock reads `inactive`, and
  neither names a pet — there is none to name.
*/
create or replace function public.resolve_scan(p_token_hash text)
returns table (result public.scan_result, pet_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tag_status public.tag_status;
  v_pet_id     uuid;
  v_result     public.scan_result;
  v_row_pet    uuid;
begin
  if not public.is_active_staff() then
    insert into public.scan_events (pet_id, actor_id, result, source)
    values (null, auth.uid(), 'unauthorized', 'online');
    return query select 'unauthorized'::public.scan_result, null::uuid;
    return;
  end if;

  select t.status, t.pet_id into v_tag_status, v_pet_id
    from public.nfc_tags t
   where t.token_hash = p_token_hash;

  if not found then
    v_result := 'unknown';
    v_row_pet := null;

  elsif v_pet_id is null then
    v_result := case when v_tag_status in ('issued', 'active')
                     then 'unassigned'::public.scan_result
                     else 'inactive'::public.scan_result end;
    v_row_pet := null;

  elsif v_tag_status <> 'active' then
    v_result := 'inactive';
    v_row_pet := v_pet_id;

  elsif not exists (
    select 1 from public.pets p where p.id = v_pet_id and p.archived_at is null
  ) then
    v_result := 'unknown';
    v_row_pet := null;

  else
    v_result := 'known';
    v_row_pet := v_pet_id;
  end if;

  insert into public.scan_events (pet_id, actor_id, result, source)
  values (v_row_pet, auth.uid(), v_result, 'online');

  return query select v_result, v_row_pet;
end;
$fn$;
