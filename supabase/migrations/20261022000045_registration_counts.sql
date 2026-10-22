-- ===========================================================================
-- Registrations by month, for the dashboards.
-- ===========================================================================
--
-- The dashboards show how many households and animals were registered in
-- each month and year. Counting that in the application would mean fetching
-- every row's dates — and PostgREST caps a response at a thousand rows, so
-- past that the figures would quietly stop growing. The database groups them
-- instead and hands back one row per kind, month and archived-or-not.
--
-- A month is the pilot city's month: `created_at` is converted to
-- Asia/Manila before it is truncated, so a household registered at 07:30 on
-- the first is counted in that month, not in the last one (which is where UTC
-- puts it).
--
-- Archived records are counted and flagged, not dropped: a record archived in
-- June was still registered in March. The dashboards show them apart.
--
-- SECURITY INVOKER, so the caller's own row-level policies decide which rows
-- are counted. It reads two timestamp columns and returns nothing else — no
-- name, address or location ever leaves through it.

create or replace function public.registration_counts()
returns table (kind text, month text, archived boolean, registered bigint)
language sql
stable
security invoker
set search_path = public, pg_temp
as $fn$
  select 'pet'::text,
         to_char(p.created_at at time zone 'Asia/Manila', 'YYYY-MM'),
         p.archived_at is not null,
         count(*)
    from public.pets p
   group by 2, 3
  union all
  select 'owner'::text,
         to_char(o.created_at at time zone 'Asia/Manila', 'YYYY-MM'),
         o.archived_at is not null,
         count(*)
    from public.owners o
   group by 2, 3;
$fn$;

comment on function public.registration_counts is
  'Households and animals registered per month (Asia/Manila), split by whether each has since been archived. Counts only; the caller''s row-level policies apply.';

revoke all on function public.registration_counts() from public, anon;
grant execute on function public.registration_counts() to authenticated;
