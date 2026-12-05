-- Registration permissions through the same role and claims as PostgREST.
begin;

create function pg_temp.assert(condition boolean, message text)
returns void language plpgsql as $fn$
begin
  if condition is not true then raise exception 'FAIL: %', message; end if;
  raise notice 'PASS: %', message;
end;
$fn$;

create function pg_temp.assert_refused(statement text, expected_message text default null)
returns void language plpgsql as $fn$
begin
  execute statement;
  raise exception 'Statement was allowed: %', statement;
exception when insufficient_privilege then
  perform pg_temp.assert(expected_message is null or sqlerrm = expected_message,
    'SQLSTATE 42501: ' || coalesce(expected_message, sqlerrm));
end;
$fn$;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated',
       'authenticated', email, 'test', now(), now()
from (values
  ('f6300000-0000-4000-8000-000000000001'::uuid, 'field@registration.local'),
  ('f6300000-0000-4000-8000-000000000002'::uuid, 'vet@registration.local'),
  ('f6300000-0000-4000-8000-000000000003'::uuid, 'admin@registration.local')
) as users(id, email);

insert into public.profiles (id, display_name, role) values
  ('f6300000-0000-4000-8000-000000000001', 'Field Tester', 'field_personnel'),
  ('f6300000-0000-4000-8000-000000000002', 'Vet Tester', 'veterinary_staff'),
  ('f6300000-0000-4000-8000-000000000003', 'Admin Tester', 'administrator');

insert into public.owners (id, first_name, last_name, registration_status,
                           household_location, location_source, location_consent_at)
values ('f6300000-0000-4000-8000-000000000010', 'Existing', 'Household', 'draft',
        public.make_household_point(124.6412, 8.4761), 'manual_pin', now());

select set_config('request.jwt.claim.sub', 'f6300000-0000-4000-8000-000000000001', true);
set local role authenticated;

select pg_temp.assert(public.has_capability('view_exact_location')
  and not public.has_capability('register_records')
  and not public.has_capability('edit_verified_records')
  and not public.has_capability('manage_tags')
  and not public.has_capability('view_aggregate_map')
  and not public.has_capability('export_reports'),
  'Field defaults allow exact reads alone');
select pg_temp.assert((select count(*) from public.get_household_location(
  'f6300000-0000-4000-8000-000000000010'
)) = 1, 'Field personnel can read the exact coordinates without a scan');

select pg_temp.assert_refused($q$insert into public.owners (first_name, last_name)
  values ('Blocked', 'Household')$q$);
select pg_temp.assert_refused($q$insert into public.pets (owner_id, name, species, sex)
  values ('f6300000-0000-4000-8000-000000000010', 'Blocked Pet', 'dog', 'male')$q$);
select pg_temp.assert_refused($q$select public.create_owner_audited(
  'Blocked', null, 'Household', null, null, null, null, 'verified',
  'owner.created', null, null, null)$q$, 'You do not have permission to register owners or pets.');
select pg_temp.assert_refused($q$select public.create_pet_audited(
  'f6300000-0000-4000-8000-000000000010', 'Blocked Pet', 'dog', null, 'male',
  null, null, null, 'verified', 'pet.created', null, null, null)$q$,
  'You do not have permission to register owners or pets.');
select pg_temp.assert_refused($q$select public.register_offline_nfc_tag_audited(
  gen_random_uuid(), repeat('ab', 32), 'CDO-45678', true, 'tag.issued_offline',
  null, null, null)$q$, 'You do not have permission to register owners or pets.');
select pg_temp.assert_refused($q$select public.capture_household_location(
  'f6300000-0000-4000-8000-000000000010', 124.64, 8.47, null, 'manual_pin')$q$,
  'You do not have permission to change household locations.');

do $fn$
declare
  item record;
  message constant text := 'You do not have permission to register owners or pets.';
  owner_id constant uuid := 'f6300000-0000-4000-8000-000000000010';
  missing_parent constant uuid := 'f6300000-0000-4000-8000-000000000099';
begin
  update public.owners set first_name = 'Blocked' where id = owner_id;
  perform pg_temp.assert(not found, 'Field personnel cannot amend legacy drafts directly');

  select * into item from public.apply_sync_operation_v2(
    gen_random_uuid(), 'owner_update', '{"firstName":"Blocked"}', now(),
    p_target_id := owner_id, p_base_version := 1);
  perform pg_temp.assert(item.status = 'rejected' and item.reason_code = 'forbidden',
    'V2 sync refuses edits to legacy drafts');

  select * into item from public.apply_sync_operation(
    gen_random_uuid(), 'owner_draft', '{"firstName":"Blocked","lastName":"Household"}', now());
  perform pg_temp.assert(item.status = 'rejected' and item.reason = message,
    'Legacy sync RPC refuses owner registration');

  select * into item from public.apply_sync_operation_with_receipt(
    gen_random_uuid(), 'pet_draft', '{"name":"Blocked Pet","species":"dog"}', now(), owner_id);
  perform pg_temp.assert(item.status = 'rejected' and item.reason_code = 'forbidden' and item.reason = message,
    'Receipt RPC refuses pet registration');

  select * into item from public.apply_sync_operation_v2(
    gen_random_uuid(), 'household_location', '{"longitude":124.64,"latitude":8.47,"source":"manual_pin"}',
    now(), p_owner_client_operation_id := missing_parent);
  perform pg_temp.assert(item.status = 'rejected' and item.reason_code = 'forbidden' and item.reason = message,
    'V2 rejects a queued point even if its household operation has not arrived');

  select * into item from public.apply_sync_operation_v2(
    gen_random_uuid(), 'scan_event', '{"method":"nfc","outcome":"malformed"}', now());
  perform pg_temp.assert(item.status = 'applied', 'Offline scan logging still works');
end;
$fn$;

reset role;
insert into public.profile_capability_grants (profile_id, capability, granted, reason) values
  ('f6300000-0000-4000-8000-000000000001', 'register_records', true, 'Explicit registration exception.'),
  ('f6300000-0000-4000-8000-000000000002', 'register_records', false, 'Explicit registration revocation.');

set local role authenticated;
select pg_temp.assert((select status from public.apply_sync_operation_v2(
  'f6300000-0000-4000-8000-000000000020', 'owner_draft',
  '{"firstName":"Granted","lastName":"Household"}', now()
)) = 'applied', 'Explicit grant allows registration');
select pg_temp.assert_refused($q$select public.register_offline_nfc_tag_audited(
  gen_random_uuid(), repeat('ab', 32), 'CDO-45678', true, 'tag.issued_offline',
  null, null, null)$q$, 'You do not have permission to manage collar tags.');

reset role;
update public.profile_capability_grants set granted = false
where profile_id = 'f6300000-0000-4000-8000-000000000001' and capability = 'register_records';
set local role authenticated;
select pg_temp.assert((select status from public.apply_sync_operation_v2(
  'f6300000-0000-4000-8000-000000000020', 'owner_draft',
  '{"firstName":"Granted","lastName":"Household"}', now()
)) = 'duplicate', 'Revocation preserves existing committed receipts');
select pg_temp.assert((select count(*) from public.sync_operations
  where client_operation_id = 'f6300000-0000-4000-8000-000000000020') = 1,
  'Replay does not create a second receipt');

select set_config('request.jwt.claim.sub', 'f6300000-0000-4000-8000-000000000002', true);
select pg_temp.assert_refused($q$select public.create_owner_audited(
  'Blocked', null, 'Household', null, null, null, null, 'verified',
  'owner.created', null, null, null)$q$, 'You do not have permission to register owners or pets.');

select set_config('request.jwt.claim.sub', 'f6300000-0000-4000-8000-000000000003', true);
select pg_temp.assert(public.create_owner_audited(
  'Admin', null, 'Household', null, null, null, null, 'verified',
  'owner.created', null, null, null) is not null, 'Administrator can still register');
reset role;

select pg_temp.assert(not exists (select from public.owners where first_name = 'Blocked')
  and not exists (select from public.pets where name = 'Blocked Pet'),
  'Refusals leave no owner or pet behind');
rollback;
