-- Synthetic staff and records. This suite leaves the local database unchanged.
begin;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', email, 'x', now(), now()
from (values
  ('fb000000-0000-4000-8000-000000000001'::uuid, 'field@offline-sync.local'),
  ('fb000000-0000-4000-8000-000000000002'::uuid, 'vet@offline-sync.local'),
  ('fb000000-0000-4000-8000-000000000003'::uuid, 'inactive@offline-sync.local')
) as staff(id, email);
insert into public.profiles (id, display_name, role, active, deactivated_at) values
  ('fb000000-0000-4000-8000-000000000001', 'Field Test', 'field_personnel', true, null),
  ('fb000000-0000-4000-8000-000000000002', 'Vet Test', 'veterinary_staff', true, null),
  ('fb000000-0000-4000-8000-000000000003', 'Inactive Test', 'field_personnel', false, now());
insert into public.owners (id, first_name, last_name)
values ('fb000000-0000-4000-8000-000000000010', 'Test', 'Household');
insert into public.pets (id, owner_id, name, species, sex)
values ('fb000000-0000-4000-8000-000000000011', 'fb000000-0000-4000-8000-000000000010', 'Test', 'dog', 'male');

insert into public.nfc_tags (pet_id, token_hash, status, verified_at)
values ('fb000000-0000-4000-8000-000000000011',
        encode(sha256(convert_to('offline-sync-test-tag', 'UTF8')), 'hex'), 'active', now());

create function pg_temp.assert(passed boolean, message text)
returns void language plpgsql as $$
begin
  if passed is not true then raise exception 'FAIL: %', message; end if;
  raise notice 'PASS: %', message;
end;
$$;

select pg_temp.assert(
  not has_table_privilege('authenticated', 'public.scan_events', 'INSERT')
  and not has_table_privilege('authenticated', 'public.sync_operations', 'INSERT'),
  'authenticated cannot insert scan evidence or ledger rows directly'
);
select pg_temp.assert(
  not has_function_privilege('anon', 'public.lookup_sync_receipts(uuid[])', 'EXECUTE')
  and not has_function_privilege('anon', 'public.apply_sync_operation_with_receipt(uuid,public.sync_entity,jsonb,timestamptz,uuid,uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.resolve_scan_token_with_receipt(text,uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.link_pet_photo(uuid,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.scan_digest_outcome(text)', 'EXECUTE'),
  'anonymous and internal-function execution grants are closed'
);

-- The legacy policy once allowed adding ledger entries directly. Exercise the
-- sequencing of unfinished legacy entries as well as a completely unknown ID.
insert into public.sync_operations (client_operation_id, profile_id, entity, operation, payload, status) values
  ('fb000000-0000-4000-8000-000000000021', 'fb000000-0000-4000-8000-000000000001', 'owner_draft', 'insert', '{}', 'pending'),
  ('fb000000-0000-4000-8000-000000000022', 'fb000000-0000-4000-8000-000000000001', 'owner_draft', 'insert', '{}', 'failed');

-- This account's override lets the tests exercise scan-based reading and
-- retryable registration dependencies independently of the role defaults.
select set_config('request.jwt.claims', '{"sub":"fb000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
insert into public.profile_capability_grants (profile_id, capability, granted, reason) values
  ('fb000000-0000-4000-8000-000000000001', 'view_exact_location', false, 'Test scan entitlements.'),
  ('fb000000-0000-4000-8000-000000000001', 'register_records', true, 'Test sync dependencies.');

select set_config('request.jwt.claims', '{"sub":"fb000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

do $$
declare
  operation_id uuid := 'fb000000-0000-4000-8000-000000000031';
  online_id uuid := 'fb000000-0000-4000-8000-000000000032';
  captured timestamptz := '2026-11-21 12:00:00+00';
  payload jsonb := '{"method":"nfc","outcome":"unresolved_offline"}';
  first_receipt record;
  replay record;
  online_scan record;
begin
  select * into first_receipt
    from public.apply_sync_operation_with_receipt(operation_id, 'scan_event', payload, captured);
  perform pg_temp.assert(first_receipt.status = 'applied' and first_receipt.persisted_at = now(), 'offline NFC capture returns the transaction timestamp');
  perform pg_temp.assert(exists (
    select 1 from public.scan_events se
    where se.client_operation_id = operation_id and se.id::text = first_receipt.entity_id
      and se.source = 'offline_queued' and se.result = 'unresolved'
      and se.actor_id = auth.uid() and se.pet_id is null and se.tag_id is null
      and se.scan_location is null and se.captured_at = captured
      and se.occurred_at = first_receipt.persisted_at
  ), 'offline scan records only permitted metadata and separates capture and persistence time');
  perform pg_temp.assert(exists (
    select 1 from public.sync_operations s
    where s.client_operation_id = operation_id and s.scan_event_id::text = first_receipt.entity_id
      and s.processed_at = first_receipt.persisted_at and s.status = 'applied'
  ), 'scan row and ledger agree');
  select * into replay from public.apply_sync_operation_with_receipt(operation_id, 'scan_event', payload, now());
  perform pg_temp.assert(replay.status = 'duplicate' and replay.entity_id = first_receipt.entity_id
    and replay.persisted_at = first_receipt.persisted_at, 'offline replay returns the original receipt');
  perform pg_temp.assert((select count(*) from public.scan_events where client_operation_id = operation_id) = 1,
    'offline replay adds no row');
  perform pg_temp.assert(exists (
    select 1 from public.lookup_sync_receipts(array[operation_id]) r
    where r.entity_id = first_receipt.entity_id and r.persisted_at = first_receipt.persisted_at
      and r.entity = 'scan_event'
  ), 'receipt lookup recovers a lost acknowledgement');

  select * into online_scan from public.resolve_scan_token_with_receipt(null, online_id);
  select * into replay from public.apply_sync_operation_with_receipt(online_id, 'scan_event', payload, captured);
  perform pg_temp.assert(online_scan.result = 'malformed' and replay.status = 'duplicate'
    and replay.persisted_at = online_scan.persisted_at and exists (
      select 1 from public.scan_events se where se.id::text = replay.entity_id and se.client_operation_id = online_id and se.source = 'online'
    ), 'online recording and offline retry share the same event and timestamp');
  perform pg_temp.assert((select count(*) from public.scan_events where client_operation_id = online_id) = 1,
    'online to offline replay adds no row');
  perform pg_temp.assert(not public.can_view_exact_location('fb000000-0000-4000-8000-000000000010'),
    'offline and malformed events convey no location entitlement');
  perform pg_temp.assert((
    select reason_code from public.apply_sync_operation_with_receipt(
      'fb000000-0000-4000-8000-000000000033', 'scan_event',
      '{"method":"nfc","outcome":"unresolved_offline","petId":"forbidden"}', captured)
  ) = 'invalid_payload', 'direct RPC rejects extra scan payload fields');
  perform pg_temp.assert((
    select reason_code from public.apply_sync_operation_with_receipt(
      'fb000000-0000-4000-8000-000000000034', 'pet_draft', '{}', captured,
      null, 'fb000000-0000-4000-8000-000000000021')
  ) = 'parent_pending', 'known pending parent is retryable');
  perform pg_temp.assert((
    select reason_code from public.apply_sync_operation_with_receipt(
      'fb000000-0000-4000-8000-000000000034', 'household_location', '{}', captured,
      null, 'fb000000-0000-4000-8000-000000000022')
  ) = 'parent_retryable', 'known failed parent is retryable');
  perform pg_temp.assert((
    select reason_code from public.apply_sync_operation_with_receipt(
      'fb000000-0000-4000-8000-000000000034', 'pet_draft', '{}', captured,
      null, 'fb000000-0000-4000-8000-000000000023')
  ) = 'invalid_reference', 'unknown parent is rejected');
  online_id := 'fb000000-0000-4000-8000-000000000036';
  select * into online_scan from public.resolve_scan_token_with_receipt('offline-sync-test-tag', online_id);
  perform pg_temp.assert(online_scan.result = 'known' and public.can_view_exact_location(
    'fb000000-0000-4000-8000-000000000010'
  ), 'an eligible online known scan still grants location entitlement');
  select * into replay from public.apply_sync_operation_with_receipt(online_id, 'scan_event', payload, captured);
  perform pg_temp.assert(replay.status = 'duplicate' and replay.persisted_at = online_scan.persisted_at and
    (select count(*) from public.scan_events where client_operation_id = online_id) = 1,
    'offline replay of a successful online scan cannot extend entitlement or add a row');
end;
$$;

reset role;
do $$
begin
  begin
    insert into public.scan_events (actor_id, pet_id, result, source)
    values ('fb000000-0000-4000-8000-000000000001', 'fb000000-0000-4000-8000-000000000011', 'known', 'offline_queued');
    raise exception 'Offline row could impersonate a known scan';
  exception when check_violation then
    raise notice 'PASS: offline row cannot impersonate a known scan';
  end;
end;
$$;

update public.nfc_tags set status = 'revoked', revoked_at = now(), revoked_reason = 'Synthetic replay test'
where pet_id = 'fb000000-0000-4000-8000-000000000011';
set local role authenticated;
select pg_temp.assert((
  select result from public.resolve_scan_token_with_receipt(
    'offline-sync-test-tag', 'fb000000-0000-4000-8000-000000000036')
) = 'inactive', 'replaying an old online receipt rechecks the revoked tag');
reset role;

-- RLS and the RPC both protect the original actor's receipt. The RPC scopes
-- even an audit-capable staff member to their own operations.
select set_config('request.jwt.claims', '{"sub":"fb000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.assert(not exists (
  select 1 from public.lookup_sync_receipts(array['fb000000-0000-4000-8000-000000000031'::uuid])
), 'another actor cannot look up a receipt');
select pg_temp.assert((
  select reason_code from public.apply_sync_operation_with_receipt(
    'fb000000-0000-4000-8000-000000000031', 'scan_event', '{"method":"nfc","outcome":"unresolved_offline"}', now())
) = 'conflict', 'another actor cannot replay an ID for its identity');
reset role;

select set_config('request.jwt.claims', '{"sub":"fb000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.assert((
  select reason_code from public.apply_sync_operation_with_receipt(
    'fb000000-0000-4000-8000-000000000038', 'scan_event', '{"method":"nfc","outcome":"unresolved_offline"}', now())
) = 'forbidden', 'inactive staff cannot ingest scans');
select pg_temp.assert((
  select status from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', null)
) = 'forbidden', 'inactive staff cannot link photos');
reset role;

-- Simulate the server-published rows that the Storage API creates.
insert into storage.objects (bucket_id, name, owner_id, user_metadata) values
  ('pet-photos', 'fb000000000000000000000000000001.png', null,
   '{"sanitizedUploader":"fb000000-0000-4000-8000-000000000001"}'),
  ('pet-photos', 'fb000000000000000000000000000002.png', null,
   '{"sanitizedUploader":"fb000000-0000-4000-8000-000000000001"}'),
  ('pet-photos', 'fb000000000000000000000000000003.png', null,
   '{"sanitizedUploader":"fb000000-0000-4000-8000-000000000002"}'),
  ('pet-photos', 'fb000000000000000000000000000004.png',
   'fb000000-0000-4000-8000-000000000001',
   '{"sanitizedUploader":"fb000000-0000-4000-8000-000000000001"}');

select set_config('request.jwt.claims', '{"sub":"fb000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select pg_temp.assert(not exists (
  select 1 from storage.objects where bucket_id = 'pet-photos'
    and name = 'fb000000000000000000000000000004.png'
), 'a staff-owned legacy object stays unreadable even if its metadata contains the marker');
select pg_temp.assert((
  select status from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000001.png')
) = 'forbidden', 'field staff without edit permission cannot link a first photo');
reset role;
insert into public.profile_capability_grants (profile_id, capability, granted, reason)
values ('fb000000-0000-4000-8000-000000000001', 'edit_verified_records', true, 'Test authorized photo linking.');
set local role authenticated;

select pg_temp.assert((
  select status from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000004.png')
) = 'not_found', 'a staff-owned legacy object cannot be linked');
select pg_temp.assert((
  select status from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000003.png')
) = 'not_found', 'field staff cannot link a photo published for another uploader');
select pg_temp.assert(exists (
  select 1 from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000001.png')
  where status = 'linked' and updated_at is not null and previous_photo_path is null
), 'field staff atomically link the first object and receive the committed row details');
reset role;
delete from public.profile_capability_grants
where profile_id = 'fb000000-0000-4000-8000-000000000001' and capability = 'edit_verified_records';
set local role authenticated;
select pg_temp.assert((
  select status from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000002.png')
) = 'forbidden', 'a revoked editor cannot replace the linked image');
reset role;

-- Evaluate the actual DELETE policy as authenticated without bypassing the
-- storage service trigger that prevents deleting bytes through SQL.
create function pg_temp.photo_delete_allowed(photo text)
returns boolean language plpgsql as $$
declare
  policy_expression text;
  allowed boolean;
begin
  select pg_get_expr(p.polqual, p.polrelid)
    into policy_expression
    from pg_policy p
   where p.polrelid = 'storage.objects'::regclass and p.polname = 'pet_photos_delete';
  if policy_expression is null then return false; end if;
  execute format(
    'select exists (select 1 from storage.objects where name = $1 and (%s))',
    policy_expression
  ) into allowed using photo;
  return has_table_privilege(current_user, 'storage.objects', 'DELETE') and allowed;
end;
$$;
set local role authenticated;
select pg_temp.assert(
  pg_temp.photo_delete_allowed('fb000000000000000000000000000002.png')
  and not pg_temp.photo_delete_allowed('fb000000000000000000000000000001.png'),
  'uploader can clean up the unlinked upload but cannot delete the linked image'
);
reset role;

select set_config('request.jwt.claims', '{"sub":"fb000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
set local role authenticated;
do $$
begin
  perform public.set_pet_photo_path_audited(
    'fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000004.png',
    'pet.updated', 'Legacy photo link should be refused', null, null);
  raise exception 'Legacy photo setter published an untrusted photo';
exception when check_violation then
  null;
end $$;
select pg_temp.assert(exists (
  select 1 from public.link_pet_photo('fb000000-0000-4000-8000-000000000011', 'fb000000000000000000000000000003.png')
  where status = 'linked' and previous_photo_path = 'fb000000000000000000000000000001.png'
), 'verified-record editor can replace and gets the actual superseded path');
select pg_temp.assert(pg_temp.photo_delete_allowed('fb000000000000000000000000000001.png'),
  'verified-record editor can clean up the superseded object');
reset role;

rollback;
