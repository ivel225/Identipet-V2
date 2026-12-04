-- Run only after applying proposal 066 to a disposable local database seeded
-- with the normal IdentiPet test fixtures. This test rolls back all changes.
begin;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000003', true);

do $test$
declare
  legacy jsonb := public.read_offline_register_source();
  dated jsonb := public.read_offline_register_source_dated();
  without_dates jsonb;
begin
  if legacy is null or dated is null or jsonb_array_length(legacy->'owners') = 0 or jsonb_array_length(legacy->'pets') = 0 then
    raise exception 'Active staff fixtures must contain owners and pets';
  end if;
  if exists (select 1 from jsonb_array_elements(dated->'owners') o where not (o ? 'createdAt') or o->>'createdAt' is null)
    or exists (select 1 from jsonb_array_elements(dated->'pets') p where not (p ? 'createdAt') or p->>'createdAt' is null) then
    raise exception 'A dated row lacks createdAt';
  end if;
  without_dates := jsonb_set(jsonb_set(dated, '{owners}',
    (select coalesce(jsonb_agg(value - 'createdAt' order by ord), '[]'::jsonb) from jsonb_array_elements(dated->'owners') with ordinality as t(value, ord))),
    '{pets}', (select coalesce(jsonb_agg(value - 'createdAt' order by ord), '[]'::jsonb) from jsonb_array_elements(dated->'pets') with ordinality as t(value, ord)));
  if legacy is distinct from without_dates then
    raise exception 'Dated source changed rows, order, or other sections';
  end if;
  if exists (select 1 from jsonb_array_elements(dated->'owners') o join public.owners a on a.id = (o->>'id')::uuid where (o->>'createdAt')::timestamptz is distinct from a.created_at)
    or exists (select 1 from jsonb_array_elements(dated->'pets') p join public.pets a on a.id = (p->>'id')::uuid where (p->>'createdAt')::timestamptz is distinct from a.created_at) then
    raise exception 'A registration timestamp does not match the source';
  end if;
  raise notice 'PASS: same rows, order and other sections; registration dates match';
end;
$test$;

select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true);
do $test$
declare
  legacy jsonb := public.read_offline_register_source();
  dated jsonb := public.read_offline_register_source_dated();
begin
  if legacy is null or dated is null then raise exception 'Field staff fixture is not active'; end if;
  if legacy is distinct from jsonb_set(jsonb_set(dated, '{owners}',
    (select coalesce(jsonb_agg(value - 'createdAt' order by ord), '[]'::jsonb) from jsonb_array_elements(dated->'owners') with ordinality as t(value, ord))),
    '{pets}', (select coalesce(jsonb_agg(value - 'createdAt' order by ord), '[]'::jsonb) from jsonb_array_elements(dated->'pets') with ordinality as t(value, ord))) then
    raise exception 'Field personnel received different rows or ordering';
  end if;
  raise notice 'PASS: field personnel see the same snapshot rows';
end $test$;

reset role;
select set_config('request.jwt.claim.sub', '', true);
insert into auth.users (id) values ('00000000-0000-4000-8000-000000000000');
insert into public.profiles (id, display_name, role, active, deactivated_at)
values ('00000000-0000-4000-8000-000000000000', 'Inactive test staff', 'veterinary_staff', false, now())
on conflict (id) do update set active = false, deactivated_at = now();
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-8000-000000000000","role":"authenticated"}', true);
select set_config('request.jwt.claim.sub', '00000000-0000-4000-8000-000000000000', true);
do $test$ begin
  if public.read_offline_register_source_dated() is not null then raise exception 'Inactive staff received a source'; end if;
  raise notice 'PASS: non-active staff receive no snapshot';
end $test$;

reset role;
do $test$ begin
  if has_function_privilege('anon', 'public.read_offline_register_source_dated()', 'execute')
    or not has_function_privilege('authenticated', 'public.read_offline_register_source_dated()', 'execute') then
    raise exception 'Unexpected dated function grants';
  end if;
  if not exists (select 1 from pg_proc where oid = 'public.read_offline_register_source_dated()'::regprocedure and not prosecdef and proconfig @> array['search_path=public, pg_temp']) then
    raise exception 'Function must be security invoker with fixed search_path';
  end if;
  raise notice 'PASS: anon denied, authenticated granted; security invoker and fixed search_path';
end $test$;
rollback;
