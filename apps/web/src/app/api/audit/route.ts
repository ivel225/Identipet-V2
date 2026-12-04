import { listRecentScans, listRecentScansPage } from "@/lib/data/repository";
import { listAuditEvents, listAuditEventsPage } from "@/lib/audit/record";
import { readPageQuery } from "@/lib/data/page-request";
import { getApiViewer } from "@/lib/session/viewer";
import { can, DEFAULT_PAGE_SIZE, type DeviceAuditLog, type PageMeta } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/audit — the console's Scan & audit log, for the field app.
 *
 * `view_audit_log`, as the page requires, and the same two reads:
 * audit entries and scans, paginated on the server when `eventsPage`/`scansPage`
 * (or `page`/`pageSize`) are requested, or capped at 100/50 for unpaged callers.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!can(viewer, "view_audit_log")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to read the audit log." },
      { status: 403 },
    );
  }

  const params = request.nextUrl.searchParams;
  const eventsPaging = readPageQuery(params, "eventsPage", "auditPage", "page");
  const scansPaging = readPageQuery(params, "scansPage", "scanPage", "page");
  const paged = eventsPaging.requested || scansPaging.requested;

  if (paged) {
    const [eventsPage, scansPage] = await Promise.all([
      listAuditEventsPage({}, { page: eventsPaging.page, pageSize: eventsPaging.pageSize }),
      listRecentScansPage({ page: scansPaging.page, pageSize: scansPaging.pageSize }),
    ]);

    const body: DeviceAuditLog & { pagination: { events: PageMeta; scans: PageMeta } } = {
      events: eventsPage.rows,
      scans: scansPage.rows.map(({ id, occurredAt, result, source }) => ({
        id,
        occurredAt,
        result,
        source,
      })),
      pagination: {
        events: {
          total: eventsPage.total,
          page: eventsPage.page,
          pageSize: eventsPage.pageSize,
          pageCount: eventsPage.pageCount,
        },
        scans: {
          total: scansPage.total,
          page: scansPage.page,
          pageSize: scansPage.pageSize,
          pageCount: scansPage.pageCount,
        },
      },
    };
    return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
  }

  const [events, scans] = await Promise.all([listAuditEvents({}, 100), listRecentScans(50)]);

  const body: DeviceAuditLog & { pagination: { events: PageMeta; scans: PageMeta } } = {
    events,
    scans: scans.map(({ id, occurredAt, result, source }) => ({ id, occurredAt, result, source })),
    pagination: {
      events: {
        total: events.length,
        page: 1,
        pageSize: events.length || DEFAULT_PAGE_SIZE,
        pageCount: 1,
      },
      scans: {
        total: scans.length,
        page: 1,
        pageSize: scans.length || DEFAULT_PAGE_SIZE,
        pageCount: 1,
      },
    },
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
