-- ---------------------------------------------------------------------------
-- Tag IDs without gaps
-- ---------------------------------------------------------------------------
--
-- Migration 036 numbered tags from a sequence. A sequence never gives a number
-- back: an issue that rolled back, a generated ID renamed by hand, a test run —
-- each spent a number for good, and the office saw CDO-000016 followed by
-- CDO-000033. Staff asked for the numbers to run without gaps.
--
-- So the next ID is now the LOWEST number no tag carries. Gaps left by earlier
-- numbering are filled first, and a number freed by a rename is used again.
--
--   * Numbers still count from 1, formatted CDO-000001. An ID typed by hand in
--     another format is simply not a number and changes nothing.
--   * Removed, replaced and deactivated tags keep their numbers — they are
--     still rows, and the unique index still holds them — so a number is never
--     handed to a second tag while the first is in the audit trail as that ID.
--   * Two people issuing at the same moment would otherwise both find the same
--     gap. The transaction-scoped advisory lock queues the second until the
--     first commits, and its search then sees the number just taken.
--   * The search is bounded: among 1..(count + 1) at least one number is free.

create or replace function public.next_nfc_tag_label()
returns text
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_number integer;
begin
  perform pg_advisory_xact_lock(hashtext('public.next_nfc_tag_label'));

  select n into v_number
    from generate_series(
           1,
           (select count(*)::integer + 1 from public.nfc_tags t where t.label ~ '^CDO-[0-9]{6}$')
         ) as n
   where not exists (
     select 1 from public.nfc_tags t where t.label = 'CDO-' || lpad(n::text, 6, '0')
   )
   order by n
   limit 1;

  return 'CDO-' || lpad(v_number::text, 6, '0');
end;
$fn$;

comment on function public.next_nfc_tag_label is
  'The lowest CDO-NNNNNN number no tag carries, serialised so concurrent issuers never find the same gap.';

revoke all on function public.next_nfc_tag_label() from public, anon;
grant execute on function public.next_nfc_tag_label() to authenticated;

-- Nothing reads the sequence any more.
drop sequence if exists public.nfc_tag_label_seq;
