import { listBarangays } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import type { NextRequest } from "next/server";

/**
 * GET /api/barangays — the barangay list, for the field app's registration form.
 *
 * The console's owner form picks a barangay from this same list, rendered on
 * the server. The device had no way to ask for it: `/api/map/barangays` needs
 * `view_aggregate_map`, which field personnel do not hold, and they are the
 * people registering households. Names and ids only — no geometry, no counts.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const rows = (await listBarangays()).map((barangay) => ({
    id: barangay.id,
    name: barangay.name,
  }));

  return Response.json({ rows }, { headers: { "Cache-Control": "private, max-age=300" } });
}
