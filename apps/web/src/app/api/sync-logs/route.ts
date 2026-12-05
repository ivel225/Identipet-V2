import { actorFrom, record } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import { stampFor, streamCsv } from "@/lib/reports/csv";
import { detailPdfDownload } from "@/lib/reports/pdf";
import {
  renderXlsx,
  XLSX_CONTENT_TYPE,
  XLSX_MAX_BYTES,
  xlsxRefusal,
  xlsxTooHeavyMessage,
  type XlsxColumnType,
} from "@/lib/reports/xlsx";
import {
  canReadMobileSyncLogs,
  exportMobileSyncLogs,
  MOBILE_SYNC_LOG_EXPORT_COLUMNS,
  parseMobileSyncLogFilters,
  recordMobileSyncLogs,
  SyncLogExportTooLarge,
  SyncLogStaffUnavailable,
} from "@/lib/reports/mobile-sync-logs";
import { getApiViewer, getExplicitViewer } from "@/lib/session/viewer";
import { PILOT_UTC_OFFSET_MINUTES, pilotTimestampOf, syncLogUploadSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

const NO_STORE = { "Cache-Control": "no-store, private" };
const MAX_BODY_BYTES = 65_536;

/**
 * An instant the database stores in UTC ("2026-12-04T11:29:23.768+00:00"),
 * as the office's clock reads it ("2026-12-04 19:29:23.768"), so the Excel
 * column holds real date-times in Philippine time. Anything else is returned
 * as it is.
 */
function pilotClock(value: unknown): unknown {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(Z|[+-]\d{2}:?\d{2})$/.test(value)) {
    return value;
  }
  const at = new Date(value).getTime();
  if (Number.isNaN(at)) return value;
  return new Date(at + PILOT_UTC_OFFSET_MINUTES * 60_000)
    .toISOString()
    .slice(0, 23)
    .replace("T", " ");
}

/** The "…_at" columns: instants, shown as Philippine date-times in Excel. */
const SYNC_LOG_TIME_COLUMNS = new Set(
  MOBILE_SYNC_LOG_EXPORT_COLUMNS.flatMap((column, i) => (column.endsWith("_at") ? [i] : [])),
);

const SYNC_LOG_COLUMN_TYPES: Record<string, XlsxColumnType> = Object.fromEntries([
  ...MOBILE_SYNC_LOG_EXPORT_COLUMNS.filter((column) => column.endsWith("_at")).map((column) => [
    column,
    "dateTime" as const,
  ]),
  ["log_kind", "code"],
  ["entity", "code"],
  ["status", "code"],
  ["delay_quality", "code"],
]);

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
  // Same rule as the Mobile sync logs page: audit readers, never Field Personnel.
  if (!canReadMobileSyncLogs(viewer))
    return error(403, "You do not have permission to read mobile sync logs.");

  const format = request.nextUrl.searchParams.get("format") ?? "csv";
  if (format !== "csv" && format !== "xlsx" && format !== "pdf")
    return error(400, "The format must be csv, xlsx or pdf.");

  const parsed = parseMobileSyncLogFilters(request.nextUrl.searchParams);
  if (!parsed.ok) return error(400, parsed.message);

  try {
    // The export is every matching row; a `page` parameter from the page's URL is ignored.
    const rows = await exportMobileSyncLogs(parsed.filters);
    // Built before the audit entry, so a file too large to send leaves no record.
    const now = new Date();
    const filename = `identipet-sync-logs-${stampFor(now)}.${format}`;
    let workbook: Uint8Array | null = null;
    let pdf: Response | null = null;
    if (format !== "csv") {
      const notes = [
        "IdentiPet · City Veterinary Office",
        `Generated ${pilotTimestampOf(now.getTime()) ?? ""} (Philippine time)`,
      ];
      // Only time columns use the local clock. Staff names stay as written.
      const localRows = rows.map((row) =>
        row.map((value, i) => (SYNC_LOG_TIME_COLUMNS.has(i) ? pilotClock(value) : value)),
      );
      if (format === "pdf") {
        const { staff, status, from, to } = parsed.filters;
        pdf = detailPdfDownload(
          filename,
          "Mobile sync logs",
          [
            ...notes,
            `Staff: ${staff ?? "all"} · Status: ${status ?? "all"} · Upload dates (UTC): ${from ?? "any start"} to ${to ? `${to} (excluded)` : "any end"}`,
            "Log times are in Philippine time. Delays are in milliseconds.",
          ],
          MOBILE_SYNC_LOG_EXPORT_COLUMNS,
          localRows,
        );
        if (!pdf.ok) return pdf;
      } else {
        workbook = renderXlsx({
          sheetName: "Mobile sync logs",
          title: "Mobile sync logs",
          notes,
          headers: MOBILE_SYNC_LOG_EXPORT_COLUMNS,
          rows: localRows,
          columnTypes: SYNC_LOG_COLUMN_TYPES,
          about: [
            {
              label: "Report",
              text: "Mobile sync logs: how each phone's offline work reached the office after it reconnected.",
            },
            { label: "Source", text: "Logs the field app sends automatically after each sync." },
            {
              label: "Times",
              text: "Every time is in Philippine time, to the millisecond; delays and durations are in milliseconds.",
            },
            { label: "Personal data", text: "Staff names only; no pet or household details." },
          ],
        });
        if (workbook.length > XLSX_MAX_BYTES) {
          return xlsxRefusal(xlsxTooHeavyMessage(workbook.length));
        }
      }
    }
    await record({
      actor: actorFrom(viewer),
      action: "report.exported",
      entityTable: "reports",
      entityId: null,
      reason: "Exported mobile sync logs",
      changes: [
        { field: "rows", before: null, after: String(rows.length) },
        {
          field: "format",
          before: null,
          after: format,
        },
      ],
    });
    if (pdf) return pdf;
    if (workbook) {
      return new Response(workbook.buffer as ArrayBuffer, {
        headers: {
          ...NO_STORE,
          "Content-Type": XLSX_CONTENT_TYPE,
          "Content-Disposition": `attachment; filename="${filename}"`,
        },
      });
    }
    return new Response(streamCsv(MOBILE_SYNC_LOG_EXPORT_COLUMNS, rows), {
      headers: {
        ...NO_STORE,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
      },
    });
  } catch (failure) {
    if (failure instanceof SyncLogExportTooLarge) return error(422, failure.message);
    if (failure instanceof SyncLogStaffUnavailable) return error(409, failure.message);
    return error(503, "Sync logs are unavailable. Try again later.");
  }
}
