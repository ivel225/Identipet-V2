begin;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}',
  true
);

do $test$
declare
  v_id uuid;
  v_reused uuid;
  v_label text;
  v_label_reused text;
  v_reason text := 'Test seed reason';
begin
  v_id := public.issue_nfc_tag_audited(null, repeat('ef', 32), 'tag.issued', null, null, null);
  select label into strict v_label from public.nfc_tags where id = v_id;
  if v_label is null then raise exception 'Expected an issued number'; end if;

  begin
    update public.nfc_tags
       set label = null, number_released_at = now(), status = 'revoked', revoked_at = now()
     where id = v_id;
    raise exception 'A direct tag update could release the number without the guarded RPC';
  exception when insufficient_privilege then
    null;
  end;

  perform set_config(
    'request.jwt.claims',
    '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}',
    true
  );
  if public.release_unwritten_tag_number(v_id) then
    raise exception 'A different staff account released the reservation';
  end if;

  perform set_config(
    'request.jwt.claims',
    '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}',
    true
  );
  if not public.release_unwritten_tag_number(v_id) then
    raise exception 'The issuer could not release an unwritten reservation';
  end if;
  if public.release_unwritten_tag_number(v_id) then
    raise exception 'A second release must leave the record alone';
  end if;
  if not exists (select 1 from public.nfc_tags where id = v_id
      and status = 'revoked' and label is null and number_released_at is not null
      and token_hash = repeat('ef', 32)) then
    raise exception 'The old identity was not preserved and retired';
  end if;
  if public.restore_stock_tag_audited(v_id, 'tag.restored', v_reason, null, null)
       is distinct from 'released' then
    raise exception 'A released identity could be restored';
  end if;
  if not exists (select 1 from public.audit_events where entity_id = v_id
      and action = 'tag.label_changed' and before_data->>'label' = v_label) then
    raise exception 'The earlier number was lost from the audit trail';
  end if;

  v_reused := public.issue_nfc_tag_audited(null, repeat('de', 32), 'tag.issued', null, null, null);
  select label into strict v_label_reused from public.nfc_tags where id = v_reused;
  if v_reused = v_id or v_label_reused is distinct from v_label then
    raise exception 'The next reservation did not reuse the number on a fresh identity';
  end if;

  perform public.verify_nfc_tag_audited(v_reused, 'tag.verified', null, null, null);
  if public.release_unwritten_tag_number(v_reused) then
    raise exception 'A verified stock tag lost its number';
  end if;
  perform public.deactivate_nfc_tag_audited(
    v_reused, v_reason, 'tag.deactivated', v_reason, null, null
  );
  if not exists (select 1 from public.nfc_tags where id = v_reused
      and label = v_label and number_released_at is null) then
    raise exception 'Ordinary stock removal gave up a tag number';
  end if;
  if public.restore_stock_tag_audited(v_reused, 'tag.restored', v_reason, null, null)
       is distinct from 'restored' then
    raise exception 'Ordinary stock could no longer be restored';
  end if;
end;
$test$;

-- A reservation that was ever scanned may be on a chip and keeps its number.
select set_config(
  'test.scanned_tag',
  public.issue_nfc_tag_audited(null, repeat('cd', 32), 'tag.issued', null, null, null)::text,
  true
);
reset role;
insert into public.scan_events (tag_id, actor_id, result, source)
values (current_setting('test.scanned_tag')::uuid,
        'a0000000-0000-4000-8000-000000000001', 'unassigned', 'online');
set local role authenticated;

do $test$
declare
  v_id uuid := current_setting('test.scanned_tag')::uuid;
begin
  if public.release_unwritten_tag_number(v_id) then
    raise exception 'A scanned reservation lost its number';
  end if;
  if not exists (select 1 from public.nfc_tags where id = v_id
      and status = 'issued' and label is not null and number_released_at is null) then
    raise exception 'A refused release changed the scanned reservation';
  end if;
end;
$test$;

rollback;
