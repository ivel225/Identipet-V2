import { listOwnersPage } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import {
  DEFAULT_PAGE_SIZE,
  SUGGESTION_LIMIT,
  deviceBrowseQuerySchema,
  type DeviceOwnerSummary,
  missingOwnerInfo,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/owners/search — one page of households, as /owners lists them.
 *
 * ## Why this may be read without a capability, when /api/pets/search may not
 *
 * They look like the same kind of endpoint and are not. `pets/search` is
 * gated on `manage_tags` because of what it is FOR: assigning a collar, an
 * operation field personnel do not perform, reached from a screen they do not
 * have. This is the register's own list, which every active staff member can
 * already open in a browser — including field personnel, who need to know
 * whether the household in front of them is on it before starting a capture.
 * Gating it here and not there would not protect the data; it would just make
 * the phone worse than the browser at the same job.
 *
 * ## What is deliberately absent
 *
 * Coordinates. `Owner` in the domain has none — they live behind
 * `get_household_location`, which re-checks `view_exact_location` on every
 * call — so this route could not leak a pin if it tried. `hasHouseholdLocation`
 * says only that one EXISTS, which is what the list needs to show a marker,
 * and is safe by the same reasoning the web list relies on.
 *
 * Contact numbers and email are absent too, for a plainer reason: the list
 * does not show them, so sending them would be handing a device data no screen
 * on it renders.
 */

export const dynamic = "force-dynamic";

/** The one page size shared with the console and the phone; suggestions use their 10-row cap. */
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
    page: params.get("page") ?? undefined,
    suggest: params.get("suggest") ?? undefined,
  });

  if (!parsed.success) {
    return Response.json(
      { error: "invalid_query", message: "That filter is not one this list accepts." },
      { status: 400 },
    );
  }

  const suggestions = parsed.data.suggest === "1";
  const result = await listOwnersPage(
    { barangayId: parsed.data.barangay, search: parsed.data.q, status: parsed.data.status },
    {
      page: suggestions ? 1 : (parsed.data.page ?? 1),
      pageSize: suggestions ? SUGGESTION_LIMIT : PAGE_SIZE,
      ...(suggestions ? { order: parsed.data.q ? "name" : "recent" } : {}),
    },
  );

  const rows: DeviceOwnerSummary[] = result.rows.map((owner) => ({
    id: owner.id,
    name: owner.fullName,
    createdAt: owner.createdAt,
    version: owner.version,
    firstName: owner.firstName,
    middleName: owner.middleName,
    lastName: owner.lastName,
    barangayId: owner.barangayId,
    barangayName: owner.barangayName,
    address: [owner.addressLine, owner.barangayName].filter(Boolean).join(", ") || null,
    registrationStatus: owner.registrationStatus,
    hasHouseholdLocation: owner.hasHouseholdLocation,
    missing: missingOwnerInfo(owner),
  }));

  return Response.json(
    { rows, total: result.total, page: result.page, pageCount: result.pageCount },
    // Household names and addresses, per viewer. Never in a shared cache.
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
