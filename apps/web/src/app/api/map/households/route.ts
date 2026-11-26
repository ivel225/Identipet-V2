import { z } from "zod";
import { listOwners, listPets, listVaccinationsForPet } from "@/lib/data/repository";
import { listHouseholdPointsInBounds } from "@/lib/location/access";
import { getApiViewer } from "@/lib/session/viewer";
import { can, pilotDateWithin, vaccinationStanding } from "@identipet/domain";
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

  /*
    The points come first, and they come from the entitlement-checked path.

    In Supabase mode `household_location` is revoked from `authenticated`
    outright, so there is no query this route could compose that would read it;
    `households_in_bounds` is the only way in, it re-checks both capabilities
    inside the database, and it records the bulk access as one audit entry
    rather than one per pin.

    Bounding happens THERE rather than here. Filtering a full set down to a
    viewport in this process would mean every request had already read every
    household's coordinates into memory, which is the bulk export this
    endpoint refuses to be.
  */
  const points = await listHouseholdPointsInBounds(bounds.data, {
    id: viewer.profile.id,
    role: viewer.role,
    grants: viewer.grants,
    active: viewer.active,
  });
  if (points.size === 0) {
    return Response.json(
      { type: "FeatureCollection", features: [] },
      { headers: { "Cache-Control": "no-store, private" } },
    );
  }

  /*
    Owners and pets are fetched in two queries and joined here rather than one
    per pin. The vaccination read below is still per pet, which is the shape
    the pet list uses too; at pilot scale — one city, a few hundred animals in
    a viewport — that is fine, and making it one query would mean computing
    vaccination standing in SQL, i.e. a second implementation of the rule.
  */
  const [owners, allPets] = await Promise.all([listOwners(), listPets()]);
  const petsByOwner = new Map<string, typeof allPets>();
  for (const pet of allPets) {
    const list = petsByOwner.get(pet.ownerId);
    if (list) list.push(pet);
    else petsByOwner.set(pet.ownerId, [pet]);
  }

  const features: {
    type: "Feature";
    geometry: { type: "Point"; coordinates: [number, number] };
    properties: HouseholdProperties;
  }[] = [];

  for (const owner of owners) {
    if (owner.archivedAt) continue;

    const point = points.get(owner.id);
    if (!point) continue;

    if (f.barangayId && owner.barangayId !== f.barangayId) continue;
    if (f.status && owner.registrationStatus !== f.status) continue;
    /*
      The date a household was registered ON, where the register is used.

      `createdAt` is a UTC instant, and slicing ten characters off it gives the
      UTC date. Cagayan de Oro is UTC+8, so a household registered at 02:00
      local is filed under the PREVIOUS day by that arithmetic — and a planner
      filtering "registered from the 6th" silently loses every registration
      made in the first eight hours of the 6th. Early field work and an
      overnight outbox drain both land squarely in that window.
    */
    if (!pilotDateWithin(owner.createdAt, f.registeredFrom, f.registeredTo)) continue;

    const pets = petsByOwner.get(owner.id) ?? [];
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
