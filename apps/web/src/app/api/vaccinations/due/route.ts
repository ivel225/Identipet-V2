import { listDue, listDuePage } from "@/lib/vaccination/due";
import { readPageQuery } from "@/lib/data/page-request";
import { getApiViewer } from "@/lib/session/viewer";
import { DEFAULT_PAGE_SIZE, type DeviceDueList, type PageMeta } from "@identipet/domain";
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

  const params = request.nextUrl.searchParams;
  const barangay = params.get("barangay")?.trim() || undefined;
  const paging = readPageQuery(params);

  if (paging.requested) {
    const result = await listDuePage(
      { barangayId: barangay },
      { page: paging.page, pageSize: paging.pageSize },
    );
    const body: DeviceDueList & PageMeta = {
      rows: result.page.rows,
      overdue: result.overdue,
      dueSoon: result.dueSoon,
      total: result.page.total,
      page: result.page.page,
      pageSize: result.page.pageSize,
      pageCount: result.page.pageCount,
    };
    return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
  }

  const due = await listDue({ barangayId: barangay });
  const body: DeviceDueList & PageMeta = {
    ...due,
    total: due.rows.length,
    page: 1,
    pageSize: due.rows.length || DEFAULT_PAGE_SIZE,
    pageCount: 1,
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
