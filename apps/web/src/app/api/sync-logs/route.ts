import { actorFrom, record } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { stampFor, toCsv } from "@/lib/reports/csv";
import {
  listMobileSyncLogs,
  MOBILE_SYNC_LOG_COLUMNS,
  recordMobileSyncLogs,
} from "@/lib/reports/mobile-sync-logs";
import { getApiViewer, getExplicitViewer } from "@/lib/session/viewer";
import { can, syncLogUploadSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

const NO_STORE = { "Cache-Control": "no-store, private" };
const MAX_BODY_BYTES = 65_536;

function error(status: number, message: string) {
  return Response.json({ message }, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;
  if (!/^Bearer\s+\S+$/i.test(request.headers.get("authorization")?.trim() ?? "")) {
    return error(401, "Sign in to the field app to send sync logs.");
  }
  const viewer = await getApiViewer(request);
  if (!viewer?.active) return error(401, "Sign in to send sync logs.");

  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) {
    return error(413, "This sync log batch is too large.");
  }
  let body: unknown;
  try {
    const raw = await request.text();
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES)
      return error(413, "This sync log batch is too large.");
    body = JSON.parse(raw);
  } catch {
    return error(400, "Send a valid sync log batch.");
  }
  const parsed = syncLogUploadSchema.safeParse(body);
  if (!parsed.success) return error(400, "Send a valid sync log batch.");

  try {
    const received = await recordMobileSyncLogs(parsed.data.entries, viewer.profile.id);
    return Response.json({ received }, { headers: NO_STORE });
  } catch {
    return error(503, "The office could not store the sync logs. Try again.");
  }
}

export async function GET(request: NextRequest) {
  if (request.headers.has("authorization")) {
    return error(401, "Sign in to the website to download sync logs.");
  }
  const viewer = await getExplicitViewer();
  if (!viewer?.active) return error(401, "Sign in to the website to download sync logs.");
  if (!can(viewer, "export_reports"))
    return error(403, "You do not have permission to export reports.");

  try {
    const rows = await listMobileSyncLogs();
    await record({
      actor: actorFrom(viewer),
      action: "report.exported",
      entityTable: "reports",
      entityId: null,
      reason: "Exported mobile sync logs",
      changes: [{ field: "rows", before: null, after: String(rows.length) }],
    });
    return new Response(toCsv(MOBILE_SYNC_LOG_COLUMNS, rows), {
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="identipet-sync-logs-${stampFor(new Date())}.csv"`,
      },
    });
  } catch {
    return error(503, "Sync logs are unavailable. Try again later.");
  }
}
