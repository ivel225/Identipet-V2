import { listPerformanceAttempts } from "@/lib/data/repository";
import { TooManyRowsError } from "@/lib/data/paging";
import { actorFrom, record } from "@/lib/audit/record";
import { stampFor, toCsv } from "@/lib/reports/csv";
import { detailPdfDownload } from "@/lib/reports/pdf";
import {
  renderXlsx,
  XLSX_CONTENT_TYPE,
  XLSX_MAX_BYTES,
  XLSX_MAX_ROWS,
  xlsxRefusal,
  xlsxTooHeavyMessage,
  xlsxTooLargeMessage,
  type XlsxColumnType,
} from "@/lib/reports/xlsx";
import { getApiViewer } from "@/lib/session/viewer";
import {
  can,
  PERFORMANCE_CSV_HEADERS,
  parsePerformanceFilters,
  performanceSince,
  performanceCsvRow,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/performance/export[?days=7&platform=&operation=&label=] — the
 * scan performance overview's attempts as CSV, Excel or PDF.
 *
 * One row per attempt behind the overview's figures, with the same filters,
 * failures and interrupted attempts included, oldest first. `export_reports`
 * only, and audited like every other export. Raw attempts are kept 30 days.
 *
 * Instants are written in the pilot city's time to the millisecond
 * ("2026-10-22 14:03:07.512"), because a spreadsheet reading a test run
 * should not have to convert from UTC; the durations beside them are what the
 * device measured, to a hundredth of a millisecond.
 */

export const dynamic = "force-dynamic";

/** "2026-10-22 14:03:07.512", in Asia/Manila (UTC+8, no daylight saving). */
function pilotInstant(iso: string): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  const shifted = new Date(time + 8 * 60 * 60 * 1000).toISOString();
  return `${shifted.slice(0, 10)} ${shifted.slice(11, 23)}`;
}

/**
 * How the Excel file reads each column: the instants as date-times, the coded
 * fields as words. The test label, error code and identifiers stay exactly
 * as recorded.
 */
const PERFORMANCE_COLUMN_TYPES: Record<string, XlsxColumnType> = Object.fromEntries([
  ...PERFORMANCE_CSV_HEADERS.filter((h) => /^date_time$|_start$|_end$/.test(h)).map((h) => [
    h,
    "dateTime" as const,
  ]),
  ["platform", "code"],
  ["role", "code"],
  ["status", "code"],
  ["interrupted", "yesNo"],
]);

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!can(viewer, "export_reports")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to export reports." },
      { status: 403 },
    );
  }
  const format = request.nextUrl.searchParams.get("format") ?? "csv";
  if (format !== "csv" && format !== "xlsx" && format !== "pdf") {
    return Response.json(
      { error: "bad_format", message: "The format must be csv, xlsx or pdf." },
      {
        status: 400,
        headers: { "Cache-Control": "no-store, private" },
      },
    );
  }
  const headers = [...PERFORMANCE_CSV_HEADERS];

  // The overview's own filters, so the file holds exactly the attempts behind its figures.
  const filters = parsePerformanceFilters(request.nextUrl.searchParams);
  const now = new Date();
  const since = performanceSince(filters.days, now.getTime());

  let attempts;
  try {
    attempts = await listPerformanceAttempts({
      since,
      platform: filters.platform,
      operation: filters.operation,
      label: filters.label,
    });
  } catch (failure) {
    // Too wide for one read in any format.
    if (failure instanceof TooManyRowsError) {
      return Response.json(
        {
          error: "too_large",
          message: `More than ${failure.limit.toLocaleString("en-US")} scan attempts match. Choose fewer days, or one platform, operation or test label.`,
        },
        { status: 422, headers: { "Cache-Control": "no-store, private" } },
      );
    }
    throw failure;
  }
  const rows = attempts.map((attempt) => performanceCsvRow(attempt, pilotInstant));

  const slug = [
    `${filters.days}d`,
    filters.platform,
    filters.operation,
    filters.label?.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  ]
    .filter(Boolean)
    .join("-");
  const filename = `identipet-scan-performance-${slug}-${stampFor(now)}.${format}`;
  const scope = `Last ${filters.days} days · platform: ${filters.platform ?? "all"} · operation: ${
    filters.operation ?? "all"
  } · label: ${filters.label ?? "all"}. Durations in milliseconds.`;
  const notes = [
    "IdentiPet · City Veterinary Office",
    scope,
    `Generated ${pilotInstant(now.toISOString()).slice(0, 16)} (Philippine time)`,
  ];
  // Built before the audit entry, so a file too large to send leaves no record.
  const pdf =
    format === "pdf" ? detailPdfDownload(filename, "Scan performance", notes, headers, rows) : null;
  if (pdf && !pdf.ok) return pdf;
  let workbook: Uint8Array | null = null;
  if (format === "xlsx") {
    if (rows.length > XLSX_MAX_ROWS) return xlsxRefusal(xlsxTooLargeMessage(rows.length));
    workbook = renderXlsx({
      sheetName: "Scan performance",
      title: "Scan performance",
      notes,
      headers,
      rows,
      columnTypes: PERFORMANCE_COLUMN_TYPES,
      about: [
        { label: "Report", text: "Scan performance: one row per timed scan, lookup or write." },
        {
          label: "Scope",
          text: `Last ${filters.days} days; platform ${filters.platform ?? "all"}; operation ${
            filters.operation ?? "all"
          }; test label ${filters.label ?? "all"}.`,
        },
        { label: "Source", text: "Timings the field app and the website record automatically." },
        {
          label: "Times",
          text: "All durations are in milliseconds. For each step: the whole retrieval, the server's share, the database's share, and the network (the whole minus the server).",
        },
        { label: "Personal data", text: "None: no names, tag codes or record contents." },
      ],
    });
    if (workbook.length > XLSX_MAX_BYTES) {
      return xlsxRefusal(xlsxTooHeavyMessage(workbook.length));
    }
  }

  await record({
    actor: actorFrom(viewer),
    action: "report.exported",
    entityTable: "reports",
    entityId: null,
    reason: "Exported scan performance",
    changes: [
      { field: "report", before: null, after: "performance" },
      { field: "format", before: null, after: format },
      { field: "rows", before: null, after: String(rows.length) },
      { field: "period", before: null, after: `last ${filters.days} days` },
      { field: "platform", before: null, after: filters.platform ?? "all" },
      { field: "operation", before: null, after: filters.operation ?? "all" },
      { field: "label", before: null, after: filters.label ?? "all" },
    ],
  });

  if (pdf) return pdf;
  if (workbook) {
    return new Response(workbook.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": XLSX_CONTENT_TYPE,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, private",
      },
    });
  }

  return new Response(toCsv(headers, rows), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store, private",
    },
  });
}
