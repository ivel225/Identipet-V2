-- ===========================================================================
-- Reading barangay boundaries out, as GeoJSON.
--
-- `barangays.boundary` has existed since migration 002 and NOTHING has ever
-- read it. `is_within_pilot_area()` uses it to decide whether a point is inside
-- the pilot, and the map — the one screen where a boundary would mean
-- something — draws household pins on a blank basemap with no districts on it
-- at all. So importing real geometry would have changed nothing anybody could
-- see, which is a poor position from which to ask somebody to go and find the
-- polygons.
--
-- ## Why a function rather than a column selection
--
-- The column is `geography(MultiPolygon, 4326)`. PostgREST would hand it back
-- as WKB hex, which a browser cannot draw without a parser this project does
-- not carry. `ST_AsGeoJSON` is one call and MapLibre consumes the result
-- directly.
--
-- ## Simplified, and by how much
--
-- Administrative boundaries are traced at survey precision — a barangay
-- outline can be tens of thousands of vertices, and a city's worth of them is
-- megabytes over a municipal connection to draw lines a few pixels wide.
-- `ST_SimplifyPreserveTopology` at roughly ten metres keeps the shape and the
-- shared edges between neighbours, which is the part that matters: simplifying
-- each barangay independently with a plain `ST_Simplify` opens gaps and
-- overlaps along boundaries that are supposed to be identical, and those show
-- up as white seams between districts.
--
-- Ten metres is chosen against what the map does: it never renders barangay
-- outlines above city zoom, where ten metres is well under one pixel. The
-- SOURCE geometry is untouched — `is_within_pilot_area()` keeps testing points
-- against the full-precision polygon, because a household near a boundary must
-- not be judged by a simplified line.
--
-- ## What it returns when nothing is loaded
--
-- No rows. The endpoint turns that into an empty FeatureCollection and the map
-- draws nothing, which is the honest rendering of "no boundary data" — as
-- opposed to a guessed outline, which would look authoritative and be wrong.
-- Barangay geometry is still not shipped: see HANDOFF §10.11 and
-- `supabase/import-barangay-boundaries.mjs`.
-- ===========================================================================

create or replace function public.barangay_boundaries()
returns table (code text, name text, geometry jsonb)
language sql
stable
security invoker
set search_path = public, extensions, pg_temp
as $$
  select
    b.code,
    b.name,
    extensions.ST_AsGeoJSON(
      extensions.ST_SimplifyPreserveTopology(b.boundary::extensions.geometry, 0.0001)
    )::jsonb
  from public.barangays b
  where b.active
    and b.boundary is not null
  order by b.code;
$$;

comment on function public.barangay_boundaries is
  'Active barangay outlines as GeoJSON, simplified for drawing only. Returns no rows until real geometry is imported. INVOKER rights; the source geometry is untouched, so is_within_pilot_area() still tests full precision.';

/*
  Readable by any signed-in staff member, and by nobody else.

  A barangay outline is public administrative data — it is on the city's own
  maps — so this is not one of the privacy gates. It is still `authenticated`
  only, because `anon` has no business enumerating anything in this schema and
  the map screen it feeds is gated on `view_aggregate_map` regardless.
*/
revoke all on function public.barangay_boundaries() from public, anon;
grant execute on function public.barangay_boundaries() to authenticated;
