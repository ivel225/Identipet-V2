import { getActiveTagForPet, getOwner, listPetsPage } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import {
  can,
  petSearchQuerySchema,
  SUGGESTION_LIMIT,
  type DeviceTaggablePet,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/pets/search — find a pet to assign a blank tag to.
 *
 * The HTTP twin of `searchPetsForTagging`, which the browser reaches as a
 * Server Action and a phone cannot. Same capability, same cap, same reasoning.
 *
 * ## Why `manage_tags` and not something weaker
 *
 * This returns OWNER NAMES. Read as "a pet lookup" it looks like something any
 * staff member should have; read as what it is — a searchable index of
 * households, reachable from a device in the field — it is the register's
 * front door. Field personnel already have a lookup that suits their work:
 * scanning a collar, which returns one animal and no contact details.
 *
 * ## Why it is capped and why the cap is small
 *
 * Ten results. An endpoint that returns everything matching a one-character
 * query is an export with extra steps, and a phone showing more than a handful
 * of results is unusable anyway.
 */

export const dynamic = "force-dynamic";

const MAX_RESULTS = SUGGESTION_LIMIT;

export async function GET(request: NextRequest) {
  /*
    getApiViewer, never getViewer. The latter falls back to administrator when
    nothing is set, which on a route hands the register to a caller with no
    credential at all — a mistake this project has shipped twice.
  */
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "manage_tags")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to manage collar tags." },
      { status: 403 },
    );
  }

  const budget = await spendRateLimit("pet_search", viewer.profile.id, 1);
  if (!budget.allowed) {
    return Response.json(
      { error: "rate_limited", message: "Too many searches. Wait a moment." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } },
    );
  }

  const parsed = petSearchQuerySchema.safeParse({
    q: request.nextUrl.searchParams.get("q") ?? undefined,
  });

  if (!parsed.success) {
    /*
      An empty result rather than an error for a too-short query. The device
      searches as somebody types, and a red message after the first character
      is noise about a state they are half a keystroke from leaving.
    */
    return Response.json({ results: [] }, { headers: { "Cache-Control": "no-store, private" } });
  }

  const query = parsed.data.q ?? "";
  const page = await listPetsPage(query ? { search: query } : {}, {
    page: 1,
    pageSize: MAX_RESULTS,
    order: query ? "name" : "recent",
  });
  const pets = page.rows;

  const results: DeviceTaggablePet[] = await Promise.all(
    pets.map(async (pet) => {
      const owner = await getOwner(pet.ownerId);
      return {
        id: pet.id,
        name: pet.name,
        createdAt: pet.createdAt,
        species: pet.species,
        ownerName: owner?.fullName ?? "Unknown owner",
        hasLiveTag: Boolean(await getActiveTagForPet(pet.id)),
      };
    }),
  );

  return Response.json(
    { results },
    // Owner names, per viewer. Never in a shared cache.
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
