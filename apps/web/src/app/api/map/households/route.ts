import { z } from "zod";
import { store } from "@/lib/data/store";
import { listVaccinationsForPet } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import { can, vaccinationStanding } from "@identipet/domain";
import type { NextRequest } from "next/server";
import type { PetSpecies, RegistrationStatus, VaccinationStanding } from "@identipet/domain";

/**
 * GET /api/map/households — clustered household points for the admin map.
 *
 * Two entitlements are required, deliberately checked SEPARATELY:
 *
 *   * `view_aggregate_map` — may this person see a city-wide view at all?
 *   * `view_exact_location` — may they see precise coordinates?
 *
 * They travel together in the default role matrix, so checking only the first
 * would appear to work forever and then leak the moment someone is granted
 * map access without location access. The map is the one screen where a
 * missing check hands over every household at once, so it is worth the
 * redundancy.
 *
 * Bounds are mandatory. Refusing to return the whole dataset is not a
 * performance nicety — an unbounded endpoint is a bulk export of every
 * registered household's coordinates behind a single request.
 */

const boundsSchema = z
  .object({
    west: z.number().min(-180).max(180),
    south: z.number().min(-90).max(90),
    east: z.number().min(-180).max(180),
    north: z.number().min(-90).max(90),
  })
  .refine((b) => b.south <= b.north, { message: "south must not exceed north" });

const filtersSchema = z.object({
  barangayId: z.string().optional(),
  species: z.enum(["dog", "cat", "other"]).optional(),
  status: z.enum(["draft", "pending", "verified", "rejected"]).optional(),
  vaccination: z.enum(["current", "due_soon", "overdue", "none"]).optional(),
  registeredFrom: z.string().optional(),
  registeredTo: z.string().optional(),
});

interface HouseholdProperties {
  ownerId: string;
  ownerName: string;
  barangayName: string | null;
  registrationStatus: RegistrationStatus;
  petCount: number;
  species: PetSpecies[];
  worstVaccinationStanding: VaccinationStanding;
}

function parseNumber(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Handles a viewport that has been panned across the antimeridian. */
function withinLongitude(lon: number, west: number, east: number): boolean {
  return west <= east ? lon >= west && lon <= east : lon >= west || lon <= east;
}

export async function GET(request: NextRequest) {
  /*
    getApiViewer, never getViewer. The latter falls back to administrator when
    no cookie is set — a UI convenience that, on an API route, hands the entire
    register to a caller carrying no credential at all. This route returned 200
    with every household and its exact coordinates to an anonymous request
    until that was found by probing it.
  */
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "view_aggregate_map")) {
    return Response.json(
      { error: "forbidden", message: "You do not have access to the household map." },
      { status: 403 },
    );
  }

  if (!can(viewer, "view_exact_location")) {
    // Deliberately a different message: this person may see the map feature
    // but not precise points, which is a distinct situation worth naming.
    return Response.json(
      {
        error: "forbidden",
        message: "You do not have permission to view exact household locations.",
      },
      { status: 403 },
    );
  }

  const params = request.nextUrl.searchParams;

  const bounds = boundsSchema.safeParse({
    west: parseNumber(params.get("west")),
    south: parseNumber(params.get("south")),
    east: parseNumber(params.get("east")),
    north: parseNumber(params.get("north")),
  });

  if (!bounds.success) {
    return Response.json(
      {
        error: "invalid_bounds",
        message:
          "Provide west, south, east and north. The map never returns every household at once.",
      },
      { status: 400 },
    );
  }

  const filters = filtersSchema.safeParse({
    barangayId: params.get("barangayId") ?? undefined,
    species: params.get("species") ?? undefined,
    status: params.get("status") ?? undefined,
    vaccination: params.get("vaccination") ?? undefined,
    registeredFrom: params.get("registeredFrom") ?? undefined,
    registeredTo: params.get("registeredTo") ?? undefined,
  });

  if (!filters.success) {
    return Response.json({ error: "invalid_filters" }, { status: 400 });
  }

  const f = filters.data;
  const { west, south, east, north } = bounds.data;
  const state = store();

  const features: {
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: HouseholdProperties;
  }[] = [];

  for (const owner of state.owners) {
    if (owner.archivedAt) continue;

    const point = state.householdLocations.get(owner.id);
    if (!point) continue;

    if (!withinLongitude(point.longitude, west, east)) continue;
    if (point.latitude < south || point.latitude > north) continue;

    if (f.barangayId && owner.barangayId !== f.barangayId) continue;
    if (f.status && owner.registrationStatus !== f.status) continue;
    if (f.registeredFrom && owner.createdAt.slice(0, 10) < f.registeredFrom) continue;
    if (f.registeredTo && owner.createdAt.slice(0, 10) > f.registeredTo) continue;

    const pets = state.pets.filter((p) => p.ownerId === owner.id && !p.archivedAt);
    if (f.species && !pets.some((p) => p.species === f.species)) continue;

    // Worst standing across the household, matching how the pet list reports
    // it — staff need the risk, not an average.
    const standings = await Promise.all(
      pets.map(async (p) => vaccinationStanding(await listVaccinationsForPet(p.id))),
    );
    const worst: VaccinationStanding = standings.includes("overdue")
      ? "overdue"
      : standings.includes("due_soon")
        ? "due_soon"
        : standings.includes("current")
          ? "current"
          : "none";

    if (f.vaccination && worst !== f.vaccination) continue;

    features.push({
      type: "Feature",
      // GeoJSON is longitude first. Same order as PostGIS.
      geometry: { type: "Point", coordinates: [point.longitude, point.latitude] },
      properties: {
        ownerId: owner.id,
        ownerName: owner.fullName,
        barangayName: owner.barangayName,
        registrationStatus: owner.registrationStatus,
        petCount: pets.length,
        species: [...new Set(pets.map((p) => p.species))],
        worstVaccinationStanding: worst,
        // Note what is NOT here: contact number, email, street address. The
        // popup shows a summary; anything more requires opening the record,
        // where the entitlement is checked again.
      },
    });
  }

  return Response.json(
    { type: "FeatureCollection", features },
    {
      // Precise household coordinates must never sit in a shared cache, and
      // the result is per-viewer anyway.
      headers: { "Cache-Control": "no-store, private" },
    },
  );
}
