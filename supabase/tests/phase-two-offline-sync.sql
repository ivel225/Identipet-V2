-- Phase 2 integration checks. All staff, pets and tags are synthetic.
begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
values
  ('fc000000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'field@phase2.local', 'x', now(), now()),
  ('fc000000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'vet@phase2.local', 'x', now(), now());

insert into public.profiles (id, display_name, role) values
  ('fc000000-0000-4000-8000-000000000001', 'Phase 2 Field', 'field_personnel'),
  ('fc000000-0000-4000-8000-000000000002', 'Phase 2 Vet', 'veterinary_staff');

insert into public.owners (id, first_name, last_name, middle_name, contact_number)
values ('fc000000-0000-4000-8000-000000000010', 'Phase', 'Household', 'Middle', '+63 917 123 0101');
insert into public.pets (id, owner_id, name, species, breed, sex)
values ('fc000000-0000-4000-8000-000000000011', 'fc000000-0000-4000-8000-000000000010', 'Synthetic Animal', 'dog', 'Old Breed', 'male');

insert into public.nfc_tags (pet_id, token_hash, status, verified_at)
values ('fc000000-0000-4000-8000-000000000011', repeat('a1', 32), 'active', now());

create function pg_temp.assert(passed boolean, message text)
returns void language plpgsql as $$
begin
  if passed is not true then raise exception 'FAIL: %', message; end if;
  raise notice 'PASS: %', message;
end;
$$;

select pg_temp.assert(
  not has_table_privilege('anon', 'public.scan_deferred_identifications', 'SELECT')
  and not has_table_privilege('authenticated', 'public.scan_deferred_identifications', 'INSERT')
  and not has_table_privilege('authenticated', 'public.scan_deferred_identifications', 'UPDATE')
  and not has_table_privilege('authenticated', 'public.scan_deferred_identifications', 'DELETE')
  and not has_function_privilege('anon', 'public.apply_sync_operation_v2(uuid,public.sync_entity,jsonb,timestamptz,uuid,uuid,uuid,integer)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.lookup_sync_receipts_v2(uuid[])', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.scan_digest_outcome(text)', 'EXECUTE'),
  'only authenticated users reach the new RPCs and no client can write deferred results');

select set_config('request.jwt.claims', '{"sub":"fc000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
insert into public.profile_capability_grants (profile_id, capability, granted, reason)
values ('fc000000-0000-4000-8000-000000000001', 'view_exact_location', false, 'Test scan-derived access.');

select set_config('request.jwt.claims', '{"sub":"fc000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
  pet uuid := 'fc000000-0000-4000-8000-000000000011';
  owner uuid := 'fc000000-0000-4000-8000-000000000010';
  event uuid := 'fc000000-0000-4000-8000-000000000030';
  receipt record;
  replay record;
begin
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'pet_update', '{"name":"Refused"}', now(), p_target_id := pet, p_base_version := 1);
  perform pg_temp.assert(receipt.status = 'rejected' and receipt.reason_code = 'forbidden' and receipt.current_version is null,
    'field personnel cannot amend a verified pet or obtain conflict details');
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'owner_archive', '{}', now(), p_target_id := owner, p_base_version := 1);
  perform pg_temp.assert(receipt.status = 'rejected' and receipt.reason_code = 'forbidden',
    'field personnel cannot archive a household');

  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'scan_event',
    jsonb_build_object('method', 'nfc', 'outcome', 'malformed', 'tokenDigest', repeat('a1',32)), now());
  perform pg_temp.assert(receipt.reason_code = 'invalid_payload', 'digest is refused on a malformed scan');

  select * into receipt from public.apply_sync_operation_v2(event, 'scan_event',
    jsonb_build_object('method', 'nfc', 'outcome', 'unresolved_offline', 'tokenDigest', repeat('a1',32)), now());
  perform pg_temp.assert(receipt.status = 'applied' and receipt.identification->>'result' = 'known'
    and receipt.identification->>'pet_id' = pet::text and not (receipt.identification ? 'tag_id'),
    'deferred scan identifies the animal without returning the internal tag ID');
  perform pg_temp.assert(exists (select 1 from public.scan_events s where s.client_operation_id = event
      and s.source = 'offline_queued' and s.result = 'unresolved' and s.pet_id is null and s.tag_id is null),
    'the scan row stays unresolved and never names a tag or pet');
  perform pg_temp.assert(not public.can_view_exact_location(owner), 'deferred identification cannot grant location access');
  perform pg_temp.assert(exists (select 1 from public.scan_deferred_identifications d where d.scan_event_id = receipt.entity_id::bigint),
    'the scanning actor can read their own deferred identification');
  perform pg_temp.assert(exists (select 1 from public.sync_operations s where s.client_operation_id = event
      and s.payload = '{"method":"nfc","outcome":"unresolved_offline"}'),
    'the scan ledger does not contain the digest');
  perform pg_temp.assert(not exists (select 1 from public.scan_deferred_identifications d
    where d.scan_event_id = receipt.entity_id::bigint and to_jsonb(d)::text like '%' || repeat('a1',32) || '%'),
    'identification storage does not contain the digest');

  select * into replay from public.apply_sync_operation_v2(event, 'scan_event',
    jsonb_build_object('method', 'nfc', 'outcome', 'unresolved_offline', 'tokenDigest', repeat('f0',32)), now());
  perform pg_temp.assert(replay.status = 'duplicate' and replay.entity_id = receipt.entity_id
    and replay.persisted_at = receipt.persisted_at and replay.identification = receipt.identification,
    'a scan replay returns the stored identification and receipt even if the incoming digest differs');
  perform pg_temp.assert(exists (select 1 from public.lookup_sync_receipts_v2(array[event]) r
    where r.identification = receipt.identification), 'receipt lookup returns the stored identification');
end $$;
reset role;

select set_config('request.jwt.claims', '{"sub":"fc000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.assert(not exists (select 1 from public.scan_deferred_identifications d join public.scan_events s on s.id = d.scan_event_id
  where s.client_operation_id = 'fc000000-0000-4000-8000-000000000030'),
  'another caller without audit access cannot read the identification');
select pg_temp.assert(not exists (select 1 from public.lookup_sync_receipts_v2(array['fc000000-0000-4000-8000-000000000030'::uuid])),
  'receipt lookup does not reveal another actor''s identification');

do $$
declare
  pet uuid := 'fc000000-0000-4000-8000-000000000011';
  owner uuid := 'fc000000-0000-4000-8000-000000000010';
  edit_id uuid := gen_random_uuid();
  original record;
  receipt record;
begin
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'owner_update', '{"email":"refused@example.test"}', now(), p_target_id := owner, p_base_version := 1);
  perform pg_temp.assert(receipt.reason_code = 'invalid_payload', 'direct RPC cannot amend fields outside the offline allowlist');

  select * into original from public.apply_sync_operation_v2(edit_id, 'owner_update', '{"firstName":"Updated","middleName":null}', now(), p_target_id := owner, p_base_version := 1);
  perform pg_temp.assert(original.status = 'applied' and original.version = 2, 'owner gets a new committed version');
  perform pg_temp.assert(exists (select 1 from public.owners o where o.id = owner and o.first_name = 'Updated'
    and o.middle_name is null and o.contact_number = '+63 917 123 0101'), 'partial edit clears an explicit null and preserves omitted fields');

  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'owner_update', '{"lastName":"More Recent"}', now(), p_target_id := owner, p_base_version := 2);
  perform pg_temp.assert(receipt.status = 'applied' and receipt.version = 3, 'an edit against the new version succeeds');
  select * into receipt from public.apply_sync_operation_v2(edit_id, 'owner_update', '{"firstName":"Ignored"}', now(), p_target_id := owner, p_base_version := 1);
  perform pg_temp.assert(receipt.status = 'duplicate' and receipt.version = original.version and receipt.persisted_at = original.persisted_at
    and receipt.entity_id = original.entity_id, 'duplicate returns the original version and time after later edits');
  perform pg_temp.assert(exists (select 1 from public.lookup_sync_receipts_v2(array[edit_id]) r
    where r.version = 2 and r.entity_id = owner::text), 'receipt lookup returns the original version');

  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'owner_update', '{"firstName":"Stale"}', now(), p_target_id := owner, p_base_version := 1);
  perform pg_temp.assert(receipt.status = 'rejected' and receipt.reason_code = 'conflict' and receipt.current_version = 3, 'stale updates return the present version');
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'owner_archive', '{}', now(), p_target_id := owner, p_base_version := 3);
  perform pg_temp.assert(receipt.status = 'rejected' and receipt.reason_code = 'conflict' and receipt.reason like '%registered animals%', 'households with live animals cannot be archived');

  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'pet_update',
    '{"sex":"female","breed":null,"distinguishingMarks":"Test marks"}', now(), p_target_id := pet, p_base_version := 1);
  perform pg_temp.assert(receipt.status = 'applied' and receipt.version = 2 and exists (select 1 from public.pets p
    where p.id = pet and p.sex = 'female' and p.breed is null and p.name = 'Synthetic Animal'), 'pet update preserves omitted fields');
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'pet_archive', '{"reason":"Synthetic reason"}', now(), p_target_id := pet, p_base_version := 1);
  perform pg_temp.assert(receipt.status = 'rejected' and receipt.reason_code = 'conflict' and receipt.current_version = 2, 'archive checks the base version too');
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'pet_archive', '{"reason":"Synthetic reason"}', now(), p_target_id := pet, p_base_version := 2);
  perform pg_temp.assert(receipt.status = 'applied' and receipt.version = 3, 'pet archive returns its committed version');
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'pet_update', '{"name":"Refused"}', now(), p_target_id := pet, p_base_version := 3);
  perform pg_temp.assert(receipt.status = 'rejected' and receipt.reason_code = 'invalid_reference', 'an archived pet cannot be edited');
  select * into receipt from public.apply_sync_operation_v2(gen_random_uuid(), 'owner_archive', '{}', now(), p_target_id := owner, p_base_version := 3);
  perform pg_temp.assert(receipt.status = 'applied' and receipt.version = 4, 'household can be archived once its last animal is archived');
end $$;
reset role;

select pg_temp.assert(
  (select count(*) from public.audit_events a where a.entity_id = 'fc000000-0000-4000-8000-000000000010'
    and a.action = 'owner.updated' and a.actor_id = 'fc000000-0000-4000-8000-000000000002') = 2
  and (select count(*) from public.audit_events a where a.entity_id = 'fc000000-0000-4000-8000-000000000011'
    and a.action = 'pet.archived' and a.reason = 'Synthetic reason') = 1,
  'only successful changes produce the normal audit entries as the signed-in actor');

select pg_temp.assert(exists (
  select 1 from public.audit_events a where a.entity_id = 'fc000000-0000-4000-8000-000000000011'
    and a.action = 'pet.updated' and a.after_data->>'distinguishingMarks' = '10 characters'
) and not exists (
  select 1 from public.sync_operations s where s.entity_id = 'fc000000-0000-4000-8000-000000000011'
    and s.payload ? 'distinguishingMarks'
), 'offline edits keep free-text marks out of the audit and receipt ledger');

rollback;
