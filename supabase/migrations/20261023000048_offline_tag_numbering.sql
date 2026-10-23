-- ---------------------------------------------------------------------------
-- Numbering blank tags offline
-- ---------------------------------------------------------------------------
--
-- Until now a blank tag could only be numbered with a signal: the server chose
-- the next free ID (next_nfc_tag_label, migration 040) and generated the code
-- written to the chip. Field staff with no signal could register households
-- and animals, and link tags already numbered at the office, but could not
-- number a new one.
--
-- Now a phone with no signal can number a tag itself: it generates the chip
-- code (128 random bits, as the server does), proposes an ID, writes the chip
-- and reads it back. All of that waits in the phone's queue and is registered
-- here when the phone next syncs.
--
-- ## Two phones, one number
--
-- Offline phones cannot see each other's numbers, so two of them can propose
-- the same ID. The rule the office chose: the FIRST to sync keeps it, and the
-- second is given the next free number automatically. The phone is told, and
-- tells its user to write the new ID on that tag — the chip is unaffected,
-- since the ID was never written to it, so the tag scans exactly as before.
--
-- That decision is made here, under the same advisory lock next_nfc_tag_label
-- takes, so two syncs arriving together are serialised and the second sees the
-- first's number as taken. (pg_advisory_xact_lock is re-entrant within a
-- transaction, so calling next_nfc_tag_label from inside the lock is safe.)
--
-- ## A retry is not a second tag
--
-- A phone whose request reached the server but whose answer was lost will send
-- the same registration again. `client_operation_id` — the id the phone gave
-- this numbering — is unique, so the retry finds the tag the first attempt
-- made and returns it, with the same final ID, instead of registering the chip
-- twice. The token hash is unique already (migration 003); a hash that exists
-- under a different operation is a different registration of the same chip,
-- which is refused rather than guessed at.

alter table public.nfc_tags add column client_operation_id uuid;

create unique index nfc_tags_client_operation_unique
  on public.nfc_tags (client_operation_id)
  where client_operation_id is not null;

comment on column public.nfc_tags.client_operation_id is
  'Set for a tag numbered on a phone with no signal: the phone''s id for that numbering, so a retried sync returns the same tag.';

-- Dropped first only so a database that ran an earlier draft of this migration
-- takes the current return type; on any other database it is a no-op.
drop function if exists public.register_offline_nfc_tag_audited(
  uuid, text, text, boolean, text, text, jsonb, jsonb
);

create or replace function public.register_offline_nfc_tag_audited(
  p_client_operation_id uuid,
  p_token_hash text,
  p_proposed_label text,
  p_confirmed boolean,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns table (tag_id uuid, label text, renumbered boolean, replayed boolean, status text)
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
  v_label text;
  v_existing_hash text;
  v_status public.tag_status;
  v_proposed text := upper(btrim(coalesce(p_proposed_label, '')));
begin
  if p_client_operation_id is null then
    raise exception 'An offline numbering needs its operation id.' using errcode = '22023';
  end if;

  -- The same lock next_nfc_tag_label takes: whoever holds it decides a number.
  perform pg_advisory_xact_lock(hashtext('public.next_nfc_tag_label'));

  -- A retry: the first attempt already registered this tag. Only a true retry
  -- — the same chip code — gets that answer; the same operation id carrying a
  -- different code is a broken client, refused rather than mapped onto a tag
  -- whose chip it does not hold.
  select t.id, t.label, t.token_hash, t.status into v_id, v_label, v_existing_hash, v_status
    from public.nfc_tags t
   where t.client_operation_id = p_client_operation_id;
  if found then
    if v_existing_hash is distinct from p_token_hash then
      raise exception 'That offline numbering was already registered with a different chip.'
        using errcode = '23505';
    end if;
    /*
      A phone may sync a tag between writing it and reading it back, so the
      first registration says unconfirmed. When the read-back follows, it is
      sent as this same operation again: that upgrades the tag, as confirming
      it online would, and nothing else about it changes.
    */
    if p_confirmed and v_status = 'issued' then
      update public.nfc_tags t
         set status = 'active', verified_at = now(), verified_by = auth.uid()
       where t.id = v_id;
      v_status := 'active';
      perform public.record_audit(
        'tag.verified', 'nfc_tags', v_id, null,
        jsonb_build_object('status', 'issued'),
        jsonb_build_object('status', 'active', 'numbered_offline', true)
      );
    end if;
    return query select v_id, v_label, v_label is distinct from v_proposed, true, v_status::text;
    return;
  end if;

  if exists (select 1 from public.nfc_tags t where t.token_hash = p_token_hash) then
    raise exception 'That chip code is already registered.' using errcode = '23505';
  end if;

  -- Keep the proposed ID when it is well formed and nobody has it; otherwise
  -- the next free number. First to sync wins.
  if v_proposed ~ '^[A-Z0-9][A-Z0-9-]*$'
     and length(v_proposed) <= 24
     and not exists (select 1 from public.nfc_tags t where t.label = v_proposed) then
    v_label := v_proposed;
  else
    v_label := public.next_nfc_tag_label();
  end if;

  insert into public.nfc_tags
    (pet_id, token_hash, status, issued_by, label, client_operation_id, verified_at, verified_by)
  values (
    null,
    p_token_hash,
    case when p_confirmed then 'active'::public.tag_status else 'issued'::public.tag_status end,
    auth.uid(),
    v_label,
    p_client_operation_id,
    case when p_confirmed then now() end,
    case when p_confirmed then auth.uid() end
  )
  returning id, nfc_tags.status into v_id, v_status;

  perform public.record_audit(
    p_action, 'nfc_tags', v_id, p_reason, p_before,
    coalesce(p_after, '{}'::jsonb) || jsonb_build_object(
      'label', v_label,
      'proposed_label', nullif(v_proposed, ''),
      'renumbered', v_label is distinct from v_proposed,
      'numbered_offline', true
    )
  );

  return query select v_id, v_label, v_label is distinct from v_proposed, false, v_status::text;
end;
$fn$;

comment on function public.register_offline_nfc_tag_audited is
  'Registers a stock tag numbered on a phone with no signal. Keeps the proposed ID if free, else the next free number (first to sync wins); a retry with the same operation id returns the same tag.';

revoke all on function public.register_offline_nfc_tag_audited(uuid, text, text, boolean, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.register_offline_nfc_tag_audited(uuid, text, text, boolean, text, text, jsonb, jsonb)
  to authenticated;
