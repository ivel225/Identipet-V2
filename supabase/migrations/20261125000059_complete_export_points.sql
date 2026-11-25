-- Preserve the existing authorization and audit in a single scalar response.
-- A set-returning RPC is truncated by the REST gateway's 1,000-row limit.
create function public.household_points_for_export_json()
returns jsonb
language sql volatile security invoker
set search_path = public, pg_temp
as $fn$
  select coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb)
    from public.household_points_for_export() p;
$fn$;
revoke all on function public.household_points_for_export_json() from public, anon;
grant execute on function public.household_points_for_export_json() to authenticated;
