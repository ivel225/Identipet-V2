import { actorFrom, record } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import { stampFor, streamCsv } from "@/lib/reports/csv";
import {
  listMobileSyncLogs,
  MOBILE_SYNC_LOG_COLUMNS,
  recordMobileSyncLogs,
  SyncLogExportTooLarge,
} from "@/lib/reports/mobile-sync-logs";
import { getApiViewer, getExplicitViewer } from "@/lib/session/viewer";
import { can, syncLogUploadSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";
import { z } from "zod";

const NO_STORE = { "Cache-Control": "no-store, private" };
const MAX_BODY_BYTES = 65_536;
const exportRange = z.object({ from: z.iso.date().optional(), to: z.iso.date().optional() });

function error(status: number, message: string, headers?: Record<string, string>) {
  return Response.json({ message }, { status, headers: { ...NO_STORE, ...headers } });
}

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;
  if (!/^Bearer\s+\S+$/i.test(request.headers.get("authorization")?.trim() ?? "")) {
    return error(401, "Sign in to the field app to send sync logs.");
  }
  const viewer = await getApiViewer(request);
  if (!viewer?.active) return error(401, "Sign in to send sync logs.");

  const budget = await spendRateLimit("sync_logs", viewer.profile.id);
  if (!budget.allowed) {
    return error(429, "Too many sync log batches. Try again later.", {
      "Retry-After": String(budget.retryAfterSeconds),
    });
  }

  const body = await readBoundedJson(request, MAX_BODY_BYTES);
  if (body.kind === "too_large") return error(413, "This sync log batch is too large.");
  if (body.kind !== "ok") return error(400, "Send a valid sync log batch.");
  const parsed = syncLogUploadSchema.safeParse(body.data);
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

  const range = exportRange.safeParse({
    from: request.nextUrl.searchParams.get("from") ?? undefined,
    to: request.nextUrl.searchParams.get("to") ?? undefined,
  });
  if (!range.success || (range.data.from && range.data.to && range.data.from >= range.data.to)) {
    return error(400, "Choose a valid UTC date range. The end date is excluded.");
  }

  try {
    const rows = await listMobileSyncLogs(range.data);
    await record({
      actor: actorFrom(viewer),
      action: "report.exported",
      entityTable: "reports",
      entityId: null,
      reason: "Exported mobile sync logs",
      changes: [{ field: "rows", before: null, after: String(rows.length) }],
    });
    return new Response(streamCsv(MOBILE_SYNC_LOG_COLUMNS, rows), {
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="identipet-sync-logs-${stampFor(new Date())}.csv"`,
      },
    });
  } catch (failure) {
    if (failure instanceof SyncLogExportTooLarge) return error(422, failure.message);
    return error(503, "Sync logs are unavailable. Try again later.");
  }
}
