-- ---------------------------------------------------------------------------
-- A readable label for each collar tag
-- ---------------------------------------------------------------------------
--
-- Staff asked for an identifier they can type when a blank tag is assigned and
-- print on the collar beside the chip -- `CDO-0042` -- so a tag can be named
-- over a counter without a phone.
--
-- ## It is NOT on the chip, and it does NOT resolve a scan
--
-- The chip keeps carrying `identipet:v1:<128 random bits>` and nothing else,
-- stored only as `token_hash`. A label is short, sequential in practice and
-- printed where anyone can read it, so resolving scans or lookups by label
-- would let somebody step through `CDO-0001`, `CDO-0002`, ... and browse the
-- register. The label is shown on the record and written to the audit entry;
-- the token remains the only key a scan uses.
--
-- ## Why unique across ALL tags, retired ones included
--
-- A printed label belongs to one physical collar for as long as that collar
-- exists. Letting a replaced tag's label be reused would make an old audit
-- entry and a new record name the same thing, and nobody reading the trail a
-- year later could tell which collar was meant.
--
-- Stored upper case, normalised by `parseTagLabel` in the domain package, so
-- the unique index needs no expression and `cdo-42` cannot sit beside `CDO-42`.
-- The format CHECK is the same rule the domain applies; the database is the
-- final authority, as everywhere else in this schema.
--
-- Nullable, because every tag issued before this has none and a label remains
-- optional.

alter table public.nfc_tags add column label text;

alter table public.nfc_tags
  add constraint nfc_tags_label_format
  check (label is null or (label ~ '^[A-Z0-9][A-Z0-9-]*$' and length(label) <= 24));

create unique index nfc_tags_label_unique
  on public.nfc_tags (label)
  where label is not null;

comment on column public.nfc_tags.label is
  'Readable label printed on the collar, e.g. CDO-0042. NOT written to the chip and NOT used to resolve scans. Unique across all tags, upper case.';

/*
  Issuing takes the label, in the same transaction as the tag and its audit
  entry. The old six-argument signature is dropped rather than overloaded: two
  functions with the same name and different arities is how a caller ends up
  on the one that silently ignores the label.
*/
drop function if exists public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb);

create or replace function public.issue_nfc_tag_audited(
  p_pet_id uuid,
  p_token_hash text,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb,
  p_label text default null
)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_tag_id uuid;
begin
  insert into public.nfc_tags (pet_id, token_hash, status, issued_by, label)
  values (p_pet_id, p_token_hash, 'issued', auth.uid(), p_label)
  returning id into v_tag_id;

  perform public.record_audit(p_action, 'nfc_tags', v_tag_id, p_reason, p_before, p_after);
  return v_tag_id;
end;
$fn$;

comment on function public.issue_nfc_tag_audited is
  'Issues a tag, with an optional printed label, and writes its audit entry in one transaction.';

revoke all on function public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb, text)
  from public, anon;
grant execute on function public.issue_nfc_tag_audited(uuid, text, text, text, jsonb, jsonb, text)
  to authenticated;
