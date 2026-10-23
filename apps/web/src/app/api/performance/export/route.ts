import { listPerformanceAttempts } from "@/lib/data/repository";
import { actorFrom, record } from "@/lib/audit/record";
import { stampFor, toCsv } from "@/lib/reports/csv";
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
 * scan performance overview's attempts as CSV.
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

  // The overview's own filters, so the file holds exactly the attempts behind its figures.
  const filters = parsePerformanceFilters(request.nextUrl.searchParams);
  const now = new Date();
  const since = performanceSince(filters.days, now.getTime());

  const attempts = await listPerformanceAttempts({
    since,
    platform: filters.platform,
    operation: filters.operation,
    label: filters.label,
  });
  const rows = attempts.map((attempt) => performanceCsvRow(attempt, pilotInstant));

  await record({
    actor: actorFrom(viewer),
    action: "report.exported",
    entityTable: "reports",
    entityId: null,
    reason: "Exported scan performance",
    changes: [
      { field: "report", before: null, after: "performance" },
      { field: "rows", before: null, after: String(rows.length) },
      { field: "period", before: null, after: `last ${filters.days} days` },
      { field: "platform", before: null, after: filters.platform ?? "all" },
      { field: "operation", before: null, after: filters.operation ?? "all" },
      { field: "label", before: null, after: filters.label ?? "all" },
    ],
  });

  const slug = [
    `${filters.days}d`,
    filters.platform,
    filters.operation,
    filters.label?.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  ]
    .filter(Boolean)
    .join("-");
  const filename = `identipet-scan-performance-${slug}-${stampFor(now)}.csv`;

  return new Response(toCsv([...PERFORMANCE_CSV_HEADERS], rows), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store, private",
    },
  });
}
