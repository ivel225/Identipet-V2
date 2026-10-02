import { listRecentScans } from "@/lib/data/repository";
import { listAuditEvents } from "@/lib/audit/record";
import { getApiViewer } from "@/lib/session/viewer";
import { can, type DeviceAuditLog } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/audit — the console's Scan & Audit Log, for the field app.
 *
 * `view_audit_log`, as the page requires, and the same two reads in the same
 * sizes: the last hundred audit entries and the last fifty scans. Read-only;
 * nothing here can change what it shows.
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

  const [events, scans] = await Promise.all([listAuditEvents({}, 100), listRecentScans(50)]);

  const body: DeviceAuditLog = {
    events,
    scans: scans.map(({ id, occurredAt, result, source }) => ({ id, occurredAt, result, source })),
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
