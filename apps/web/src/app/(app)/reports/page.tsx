import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { Pagination } from "@/components/ui/pagination";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { canReadMobileSyncLogs } from "@/lib/reports/mobile-sync-logs";
import Link from "next/link";
import {
  listBarangays,
  listPerformanceAttempts,
  listRegistrationCounts,
} from "@/lib/data/repository";
import { ScanPerformanceOverview } from "@/components/perf/performance-results";
import { parseReportFilters } from "@/lib/reports/filters";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";
import {
  can,
  MONTH_NAMES,
  pilotToday,
  REPORT_KINDS,
  sortByBarangayName,
  parsePerformanceFilters,
  performanceSince,
  summariseOverview,
  summariseRegistrations,
} from "@identipet/domain";

export const metadata = { title: "Reports" };

const REPORTS = REPORT_KINDS;

const SELECT =
  "border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 py-2 text-sm";

export default async function ReportsPage({ searchParams }: PageProps<"/reports">) {
  const { allowed } = await requireCapability("export_reports");
  if (!allowed) return <PermissionDeniedState what="reports" />;

  const viewer = await getViewer();
  const includesCoordinates = viewer ? can(viewer, "view_exact_location") : false;

  /*
    The filters live in the address, so a chosen slice survives a reload and
    can be bookmarked; each download link carries them on to the export, which
    parses them again and refuses anything it cannot understand.
  */
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const key of ["barangay", "year", "month"] as const) {
    const value = params[key];
    if (typeof value === "string" && value !== "") query.set(key, value);
  }
  const parsed = parseReportFilters(query);
  const filters = parsed.ok ? parsed.filters : { barangayId: null, year: null, month: null };
  const suffix = parsed.ok && query.size > 0 ? `?${query.toString()}` : "";

  // The scan performance overview's own filters, independent of the reports'.
  const perfQuery = new URLSearchParams();
  for (const key of ["days", "platform", "operation", "label"] as const) {
    const value = params[key];
    if (typeof value === "string" && value !== "") perfQuery.set(key, value);
  }
  const perfFilters = parsePerformanceFilters(perfQuery);
  const since = performanceSince(perfFilters.days);

  // The download list pages on the server like every other list, with the
  // shared page size. Paging never changes what a download contains.
  const pageSize = pageSizeParam(params.pageSize);
  const reports = pageArray(REPORTS, { page: pageParam(params.page), pageSize });
  const pagerParams: Record<string, string | undefined> = {
    ...Object.fromEntries(query.entries()),
    ...Object.fromEntries(perfQuery.entries()),
    pageSize: pageSize ? String(pageSize) : undefined,
  };

  const [barangays, registrationRows, performanceAttempts] = await Promise.all([
    listBarangays(),
    listRegistrationCounts(),
    // Every label in the period, for the label filter; the label itself is applied below.
    listPerformanceAttempts({
      since,
      platform: perfFilters.platform,
      operation: perfFilters.operation,
    }),
  ]);
  const perfLabels = [
    ...new Set(performanceAttempts.map((a) => a.testId).filter((l): l is string => l !== null)),
  ].sort();
  const overview = summariseOverview(
    perfFilters.label
      ? performanceAttempts.filter((a) => a.testId === perfFilters.label)
      : performanceAttempts,
  );

  // Every year anything was registered, this year, and next year — a
  // vaccination can fall due next year, and that is a month worth planning.
  const thisYear = Number(pilotToday().slice(0, 4));
  const years = [
    ...new Set([...summariseRegistrations(registrationRows, thisYear).years, thisYear + 1]),
  ].sort((a, b) => b - a);

  const chosenBarangay = barangays.find((b) => b.id === filters.barangayId)?.name ?? null;
  const chosenPeriod =
    filters.year === null
      ? null
      : filters.month === null
        ? String(filters.year)
        : `${MONTH_NAMES[filters.month - 1]} ${filters.year}`;

  return (
    <>
      <PageHeader
        title="Reports"
        description="CSV extracts for the pilot review, sorted by barangay. Every export is recorded in the audit log."
      />

      <div
        className={`mb-4 rounded-xl border p-3 text-sm ${
          includesCoordinates
            ? "border-warning/40 bg-warning-soft text-warning"
            : "border-border-base bg-surface-sunken text-text-muted"
        }`}
      >
        {includesCoordinates ? (
          <>
            <p className="font-medium">These exports include exact household coordinates</p>
            <p className="mt-1">
              You hold the exact-location permission, so the owner register will contain precise
              points. Treat the downloaded file as you would the register itself.
            </p>
          </>
        ) : (
          <p>
            Coordinate columns will read <strong>restricted</strong> in your exports — you do not
            hold the exact-location permission. Every other column is included.
          </p>
        )}
      </div>

      <Card>
        <form className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_auto] sm:items-end">
          {[...perfQuery.entries()].map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div>
            <label htmlFor="report-barangay" className="text-sm font-medium">
              Barangay
            </label>
            <select
              id="report-barangay"
              name="barangay"
              defaultValue={filters.barangayId ?? ""}
              className={`${SELECT} mt-1`}
            >
              <option value="">All barangays</option>
              {sortByBarangayName(barangays).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="report-year" className="text-sm font-medium">
              Year
            </label>
            <select
              id="report-year"
              name="year"
              defaultValue={filters.year ?? ""}
              className={`${SELECT} mt-1`}
            >
              <option value="">All years</option>
              {years.map((year) => (
                <option key={year} value={year}>
                  {year}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="report-month" className="text-sm font-medium">
              Month
            </label>
            <select
              id="report-month"
              name="month"
              defaultValue={filters.month ?? ""}
              className={`${SELECT} mt-1`}
            >
              <option value="">All months</option>
              {MONTH_NAMES.map((name, index) => (
                <option key={name} value={index + 1}>
                  {name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 rounded-lg px-4 py-2 text-sm font-medium"
          >
            Apply filters
          </button>
        </form>

        {parsed.ok ? (
          <p className="text-text-muted mt-3 text-sm" data-testid="report-scope">
            Downloads below cover{" "}
            <strong className="text-text">{chosenBarangay ?? "every barangay"}</strong>
            {chosenPeriod ? (
              <>
                {" "}
                in <strong className="text-text">{chosenPeriod}</strong> — by registration date for
                the owner and pet registers, and by due date for vaccinations due
              </>
            ) : (
              ", across all dates"
            )}
            .
          </p>
        ) : (
          <p className="text-danger mt-3 text-sm font-medium" role="alert">
            {parsed.message}
          </p>
        )}
      </Card>

      <ul className="mt-4 space-y-3">
        {reports.rows.map((report) => (
          <li key={report.kind}>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold">{report.name}</h2>
                  <p className="text-text-muted mt-1 text-sm">{report.description}</p>
                </div>
                {parsed.ok ? (
                  <a
                    href={`/api/reports/${report.kind}${suffix}`}
                    download
                    className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 shrink-0 items-center rounded-lg px-4 text-sm font-medium"
                  >
                    Download CSV
                    <span className="sr-only"> for {report.name}</span>
                  </a>
                ) : null}
              </div>
            </Card>
          </li>
        ))}
      </ul>
      <Pagination
        page={reports}
        base="/reports"
        params={pagerParams}
        noun={{ one: "report", many: "reports" }}
      />

      {/* Sync logs are read and exported on their own page, by audit readers only. */}
      {canReadMobileSyncLogs(viewer) ? (
        <Card className="mt-4">
          <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">Mobile sync logs</h2>
              <p className="text-text-muted mt-1 text-sm">
                Sync timing, status and attempts sent automatically by the field app, with filters
                and a CSV export.
              </p>
            </div>
            <Link
              href="/audit/sync-logs"
              className="border-border-strong bg-surface-raised hover:bg-surface-sunken inline-flex min-h-11 shrink-0 items-center rounded-lg border px-4 text-sm font-medium"
            >
              Open mobile sync logs
            </Link>
          </div>
        </Card>
      ) : null}

      <ScanPerformanceOverview
        key={JSON.stringify(perfFilters)}
        overview={overview}
        filters={perfFilters}
        labels={perfLabels}
        keep={Object.fromEntries(query.entries())}
      />
    </>
  );
}
