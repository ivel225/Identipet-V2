-- ---------------------------------------------------------------------------
-- Reading many household points at once
-- ---------------------------------------------------------------------------
--
-- `get_household_location` is the sanctioned path for ONE household, and it is
-- the right shape for a detail page. Two screens legitimately need many points
-- at once — the city-wide map and the CSV export — and calling it once per
-- household would mean a query per pin and an audit entry per pin, which
-- floods the trail so thoroughly that the entries stop being readable.
--
-- These two functions serve those screens. What they share with the single
-- read: `household_location` is revoked from `authenticated`, so reaching it
-- needs DEFINER rights, and DEFINER rights mean the entitlement check has to be
-- written out here rather than delegated to a policy.
--
-- ## Why the CAPABILITY, not `can_view_exact_location`
--
-- `can_view_exact_location` is true either for somebody holding the capability
-- OR for field personnel within the window after scanning that household's
-- pet. That second branch entitles them to ONE household — the one they are
-- standing outside. Using it here would turn a single scan into a city-wide
-- map of every registered address, which is the precise leak the scan window
-- was scoped to avoid. So these ask for the capability outright.
--
-- ## One audit entry per read, not per household
--
-- The trail records that a bulk read happened, by whom, and how many points it
-- returned — never the coordinates. An audit table that quotes the value it is
-- guarding becomes a second permanent copy of it, readable by anybody holding
-- the weaker `view_audit_log`.
--
-- The count is accumulated by the loop that returns the rows, NOT read back
-- from `GET DIAGNOSTICS ... ROW_COUNT` after a `return query`. PostgreSQL
-- documents `RETURN QUERY` as setting `FOUND` and says nothing about
-- `ROW_COUNT`, so a count taken that way is an assumption — and one whose
-- failure mode is silent: every bulk read would be recorded as returning zero
-- points, in the one record that exists to show how much was disclosed.
--
-- A second identical scan would be honest too, but it restates the predicate,
-- and the predicate is the part with the antimeridian case in it.

create or replace function public.households_in_bounds(
  p_west   double precision,
  p_south  double precision,
  p_east   double precision,
  p_north  double precision
)
returns table (owner_id uuid, longitude double precision, latitude double precision)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  /*
    Both capabilities, checked separately and deliberately.

    They travel together in the default role matrix, so checking only one would
    appear to work forever and then leak the moment somebody is granted map
    access without location access. The map is the one screen where a missing
    check hands over every household at once.
  */
  if not (public.has_capability('view_aggregate_map')
          and public.has_capability('view_exact_location')) then
    perform public.record_audit(
      'location.bulk_view_refused',
      'owners',
      null,
      'Caller is not entitled to a map of exact household locations.'
    );
    return;
  end if;

  v_count := 0;

  /*
    An antimeridian-crossing viewport has west > east, and the naive
    `between west and east` returns nothing for it. Cagayan de Oro is nowhere
    near 180 degrees, but a bounds filter that silently returns an empty map
    for a legal input gets diagnosed as "the data is missing" rather than "the
    query is wrong", and that is an expensive afternoon.
  */
  for owner_id, longitude, latitude in
    select
      o.id,
      extensions.ST_X(o.household_location::extensions.geometry),
      extensions.ST_Y(o.household_location::extensions.geometry)
    from public.owners o
    where o.household_location is not null
      and o.archived_at is null
      and extensions.ST_Y(o.household_location::extensions.geometry)
            between p_south and p_north
      and case
            when p_west <= p_east then
              extensions.ST_X(o.household_location::extensions.geometry)
                between p_west and p_east
            else
              extensions.ST_X(o.household_location::extensions.geometry) >= p_west
              or extensions.ST_X(o.household_location::extensions.geometry) <= p_east
          end
  loop
    v_count := v_count + 1;
    return next;
  end loop;

  perform public.record_audit(
    'location.bulk_viewed',
    'owners',
    null,
    'Held view_aggregate_map and view_exact_location.',
    null,
    jsonb_build_object(
      'points_returned', v_count,
      'west', p_west, 'south', p_south, 'east', p_east, 'north', p_north
    )
  );
end;
$fn$;

comment on function public.households_in_bounds is
  'Exact points inside a viewport. Requires view_aggregate_map AND view_exact_location.';

/*
  Every point, for the CSV export.

  Deliberately unbounded, and deliberately behind a different capability. The
  map endpoint refuses an unbounded request because an unbounded map endpoint
  is a bulk export of every registered household's coordinates behind a single
  GET. This function IS that export — which is why it is reachable only by
  somebody holding `export_reports` as well, and why it records what it did.
*/
create or replace function public.household_points_for_export()
returns table (owner_id uuid, longitude double precision, latitude double precision)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_count integer;
begin
  if not (public.has_capability('export_reports')
          and public.has_capability('view_exact_location')) then
    perform public.record_audit(
      'location.bulk_view_refused',
      'owners',
      null,
      'Caller is not entitled to export exact household locations.'
    );
    return;
  end if;

  v_count := 0;

  for owner_id, longitude, latitude in
    select
      o.id,
      extensions.ST_X(o.household_location::extensions.geometry),
      extensions.ST_Y(o.household_location::extensions.geometry)
    from public.owners o
    where o.household_location is not null
      and o.archived_at is null
  loop
    v_count := v_count + 1;
    return next;
  end loop;

  perform public.record_audit(
    'location.bulk_exported',
    'owners',
    null,
    'Held export_reports and view_exact_location.',
    null,
    jsonb_build_object('points_returned', v_count)
  );
end;
$fn$;

comment on function public.household_points_for_export is
  'Every exact point, for CSV export. Requires export_reports AND view_exact_location.';

revoke all on function
  public.households_in_bounds(double precision, double precision, double precision, double precision)
  from public, anon;
grant execute on function
  public.households_in_bounds(double precision, double precision, double precision, double precision)
  to authenticated;

revoke all on function public.household_points_for_export() from public, anon;
grant execute on function public.household_points_for_export() to authenticated;
