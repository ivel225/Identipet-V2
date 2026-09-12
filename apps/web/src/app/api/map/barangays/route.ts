import { listBarangayBoundaries, listBarangays } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/map/barangays — the district outlines the map draws under the pins.
 *
 * `barangays.boundary` has existed since migration 002 and nothing read it, so
 * the map drew households on a blank basemap with no districts on it. A pin
 * without a boundary around it answers "where is this household" and not "which
 * barangay is under-covered", which is the question a vaccination round is
 * planned from.
 *
 * ## What this is not
 *
 * Not a privacy gate. A barangay outline is public administrative data and is
 * on the city's own maps; it says nothing about any household. It is gated on
 * `view_aggregate_map` anyway — the same capability as the screen that draws
 * it — because an endpoint reachable by somebody who cannot open the map is a
 * loose end, not a feature. There is no coordinate here that belongs to a
 * person, so unlike `/api/map/households` this one has no exact-location tier.
 *
 * ## It returns an empty collection until geometry is imported
 *
 * No polygons ship with this project, and they are deliberately not invented:
 * these lines decide whether a real household counts as inside the pilot. See
 * `supabase/import-barangay-boundaries.mjs`. An empty FeatureCollection is the
 * honest rendering of "no boundary data" — a guessed outline would look
 * authoritative and be wrong.
 *
 * ## Cacheable, unlike the household endpoint
 *
 * Boundaries change when a city redistricts, which is to say almost never, and
 * they are identical for every viewer. So this may be cached — briefly, and
 * privately, because it still requires a session and the service worker must
 * not keep it: the worker refuses `/api/*` outright, which is what actually
 * enforces that.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "view_aggregate_map")) {
    return Response.json(
      {
        error: "forbidden",
        message: "You do not have access to the household map.",
      },
      { status: 403 },
    );
  }

  const [boundaries, barangays] = await Promise.all([listBarangayBoundaries(), listBarangays()]);

  /*
    `id` is carried as well as `code`, because the households endpoint filters
    by `barangayId`. The field app builds its Barangay filter from this one
    response rather than asking for a second list; without the id it could draw
    the districts but not filter by one.
  */
  const idByCode = new Map(barangays.map((b) => [b.code, b.id]));

  const features = boundaries.map((barangay) => ({
    type: "Feature" as const,
    geometry: barangay.geometry,
    properties: {
      id: idByCode.get(barangay.code) ?? null,
      code: barangay.code,
      name: barangay.name,
    },
  }));

  return Response.json(
    { type: "FeatureCollection", features },
    {
      headers: {
        /*
          A short private cache. The map re-fetches on every filter change and
          the answer does not depend on the filters, so without this a clerk
          adjusting a species filter re-downloads eighty polygons each time.
          `private` because a session is still required; the service worker
          refuses `/api/*` regardless, which is what keeps it off the disk.
        */
        "Cache-Control": "private, max-age=300",
      },
    },
  );
}
