import { getOwner } from "@/lib/data/repository";
import { getHouseholdLocation } from "@/lib/location/access";
import { getApiViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/owners/:id/location — one household's point, for "Show on the map".
 *
 * The field app's counterpart of `/map?owner=<id>`. The device asks by owner id
 * and the point is resolved here, through `getHouseholdLocation` — the only
 * sanctioned read path for coordinates, which re-checks entitlement and records
 * the access.
 *
 * Gated on `view_exact_location` as the map page is: the map is where a pin is
 * looked at, and somebody who cannot open the map should not get its centre.
 *
 * Every refusal is the same 404 with the same sentence. An owner that does not
 * exist, one that is archived, one with no point, and one this caller may not
 * see are indistinguishable — telling them apart would let somebody probe which
 * households have been surveyed.
 */

export const dynamic = "force-dynamic";

const NONE = Response.json(
  { error: "not_found", message: "That household has no location you can be shown." },
  { status: 404, headers: { "Cache-Control": "no-store, private" } },
);

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "view_exact_location")) return NONE.clone();

  const { id } = await context.params;
  const owner = await getOwner(id);
  if (!owner || owner.archivedAt) return NONE.clone();

  const point = await getHouseholdLocation(owner.id, {
    id: viewer.profile.id,
    role: viewer.role,
    active: viewer.active,
  });
  if (!point) return NONE.clone();

  return Response.json(
    { longitude: point.longitude, latitude: point.latitude },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
