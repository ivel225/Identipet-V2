import { listDue } from "@/lib/vaccination/due";
import { getApiViewer } from "@/lib/session/viewer";
import type { DeviceDueList } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/vaccinations/due — the vaccination round's work list, for the phone.
 *
 * Any active member of staff. It names animals and households by barangay,
 * which the Pets and Owners registers already show every signed-in role, and
 * no coordinates or contact details travel with it.
 *
 * `?barangay=<id>` narrows it to one barangay, which is how a round is planned.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const barangay = request.nextUrl.searchParams.get("barangay")?.trim() || undefined;
  const due = await listDue({ barangayId: barangay });

  const body: DeviceDueList = due;
  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
