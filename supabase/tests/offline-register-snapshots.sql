begin;

set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}',
  true
);

do $test$
declare
  v_source jsonb := public.read_offline_register_source();
  v_id uuid := '7a82a036-6584-4bac-a4ff-506bfd1b6620';
begin
  if jsonb_array_length(v_source->'owners') < 1
    or jsonb_array_length(v_source->'pets') < 1
    or (v_source->'owners'->0) ?| array['email', 'contactNumber', 'addressLine', 'latitude']
  then
    raise exception 'Offline source is incomplete or exposes contact/location data';
  end if;
  perform public.save_offline_register_snapshot(v_id, array['first page', 'second page']);
  if public.read_offline_register_part(v_id, 2)->>'body' is distinct from 'second page' then
    raise exception 'Could not read the immutable continuation';
  end if;
  if public.read_offline_register_part(v_id, 3) is distinct from '{"body":null}'::jsonb then
    raise exception 'Missing part did not preserve the snapshot identity';
  end if;
end;
$test$;

select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000002","role":"authenticated"}',
  true
);
do $test$
begin
  if public.read_offline_register_part('7a82a036-6584-4bac-a4ff-506bfd1b6620', 1) is not null then
    raise exception 'Another staff profile could read the snapshot';
  end if;
end;
$test$;

reset role;
update public.offline_register_snapshots set expires_at = now() - interval '1 second'
 where id = '7a82a036-6584-4bac-a4ff-506bfd1b6620';
set local role authenticated;
select set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}',
  true
);

do $test$
begin
  if public.read_offline_register_part('7a82a036-6584-4bac-a4ff-506bfd1b6620', 1) is not null then
    raise exception 'Expired snapshot was readable';
  end if;
end;
$test$;

rollback;
