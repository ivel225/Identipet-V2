import { getOwner, listPetsPage, listVaccinationsForPet } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import {
  DEFAULT_PAGE_SIZE,
  deviceBrowseQuerySchema,
  formatAge,
  vaccinationStanding,
  type DevicePetSummary,
  missingPetInfo,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/pets/list — one page of animals, as /pets lists them.
 *
 * Not to be confused with its neighbour `/api/pets/search`, which they are
 * one directory apart from and which answers a different question:
 *
 *   * `search` picks ONE animal to assign a blank collar to. It needs
 *     `manage_tags`, returns eight rows, and reports whether each already
 *     holds a live tag.
 *   * `list` (this) is the register's own browse. Any active staff member may
 *     read it, it pages, and it carries the badges the web list shows.
 *
 * Keeping them separate is what lets the capability differ. Folding the browse
 * into the search would mean either gating a list field personnel need, or
 * opening a tagging endpoint to people who cannot tag.
 *
 * ## The cost, stated plainly
 *
 * Each row costs an owner read and a vaccination read — the same N+1 twice
 * over the web page carries, and the same reason both are paged. Twenty rows,
 * the shared page size, is a phone screen's worth and the same page the
 * console shows, so a page number means the same rows on both.
 */

export const dynamic = "force-dynamic";

/** The one page size shared with the console and the phone (@identipet/domain). */
const PAGE_SIZE = DEFAULT_PAGE_SIZE;

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const params = request.nextUrl.searchParams;
  const parsed = deviceBrowseQuerySchema.safeParse({
    barangay: params.get("barangay") ?? undefined,
    q: params.get("q") ?? undefined,
    status: params.get("status") ?? undefined,
    species: params.get("species") ?? undefined,
    page: params.get("page") ?? undefined,
  });

  if (!parsed.success) {
    return Response.json(
      { error: "invalid_query", message: "That filter is not one this list accepts." },
      { status: 400 },
    );
  }

  const result = await listPetsPage(
    {
      barangayId: parsed.data.barangay,
      search: parsed.data.q,
      species: parsed.data.species,
      status: parsed.data.status,
    },
    { page: parsed.data.page ?? 1, pageSize: PAGE_SIZE },
  );

  const rows: DevicePetSummary[] = await Promise.all(
    result.rows.map(async (pet) => {
      const [owner, vaccinations] = await Promise.all([
        getOwner(pet.ownerId),
        listVaccinationsForPet(pet.id),
      ]);

      return {
        id: pet.id,
        ownerId: pet.ownerId,
        version: pet.version,
        name: pet.name,
        createdAt: pet.createdAt,
        species: pet.species,
        breed: pet.breed,
        color: pet.color,
        markings: pet.distinguishingMarks,
        /*
          Formatted here rather than sent as a birth date.

          Age is derived, never stored, and `formatAge` is the one derivation
          both apps use. Sending the raw date would mean the phone deriving it
          a second way — and the web app already learned what that costs, in
          the month boundary bug documented in `ageInMonths`.
        */
        age: formatAge(pet.birthDate),
        ownerName: owner?.fullName ?? "Unknown owner",
        registrationStatus: pet.registrationStatus,
        vaccination: vaccinationStanding(vaccinations),
        missing: missingPetInfo(pet),
      };
    }),
  );

  return Response.json(
    { rows, total: result.total, page: result.page, pageCount: result.pageCount },
    // Owner names, per viewer. Never in a shared cache.
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
