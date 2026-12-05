import { ButtonLink, Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { Pagination } from "@/components/ui/pagination";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { listBarangays, listRegistrationCounts } from "@/lib/data/repository";
import { parseReportFilters } from "@/lib/reports/filters";
import { SUMMARY_REPORTS } from "@/lib/reports/summary";
import { ReportFilters } from "@/components/reports/report-filters";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";
import {
  can,
  MONTH_NAMES,
  pilotToday,
  REPORT_KINDS,
  sortByBarangayName,
  summariseRegistrations,
} from "@identipet/domain";

export const metadata = { title: "Reports" };

const REPORTS = REPORT_KINDS;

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

  // The download list pages on the server like every other list, with the
  // shared page size. Paging never changes what a download contains.
  const pageSize = pageSizeParam(params.pageSize);
  const reports = pageArray(REPORTS, { page: pageParam(params.page), pageSize });
  const pagerParams: Record<string, string | undefined> = {
    ...Object.fromEntries(query.entries()),
    pageSize: pageSize ? String(pageSize) : undefined,
  };

  const [barangays, registrationRows] = await Promise.all([
    listBarangays(),
    listRegistrationCounts(),
  ]);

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

  // CSV keeps its plain address; the other formats add one parameter.
  const exportHref = (kind: string, format: ExportFormat) =>
    format === "csv"
      ? `/api/reports/${kind}${suffix}`
      : `/api/reports/${kind}${suffix ? `${suffix}&` : "?"}format=${format}`;

  return (
    <>
      <PageHeader
        title="Reports"
        description="Download any report as Excel, PDF or CSV. Every export is recorded in the audit log."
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

      <ReportFilters
        barangays={sortByBarangayName(barangays).map(({ id, name }) => ({ id, name }))}
        years={years}
        initial={{
          barangay: filters.barangayId ?? "",
          year: filters.year === null ? "" : String(filters.year),
          month: filters.month === null ? "" : String(filters.month),
        }}
        keep={{}}
        scope={
          parsed.ok ? (
            <p className="text-text-muted mt-3 text-sm" data-testid="report-scope">
              Downloads below cover{" "}
              <strong className="text-text">{chosenBarangay ?? "every barangay"}</strong>
              {chosenPeriod ? (
                <>
                  {" "}
                  in <strong className="text-text">{chosenPeriod}</strong> — by registration date
                  for the owner and pet registers, and by due date for vaccinations due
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
          )
        }
      >
        <h2 className="text-text-muted mt-6 mb-2 text-xs font-semibold tracking-wide uppercase">
          Summaries
        </h2>
        <ul className="space-y-3">
          {SUMMARY_REPORTS.map((report) => (
            <li key={report.kind}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">{report.name}</h3>
                    <p className="text-text-muted mt-1 text-sm">{report.description}</p>
                  </div>
                  {parsed.ok ? (
                    <DownloadLinks
                      name={report.name}
                      href={(format) => exportHref(report.kind, format)}
                      formats={["xlsx", "pdf", "csv"]}
                    />
                  ) : null}
                </div>
              </Card>
            </li>
          ))}
        </ul>

        <h2 className="text-text-muted mt-6 mb-2 text-xs font-semibold tracking-wide uppercase">
          Detailed registers
        </h2>
        <ul className="space-y-3">
          {reports.rows.map((report) => (
            <li key={report.kind}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3 sm:flex-nowrap">
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold">{report.name}</h3>
                    <p className="text-text-muted mt-1 text-sm">{report.description}</p>
                  </div>
                  {parsed.ok ? (
                    <DownloadLinks
                      name={report.name}
                      href={(format) => exportHref(report.kind, format)}
                      formats={["xlsx", "pdf", "csv"]}
                    />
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
      </ReportFilters>

      {/*
        Scan performance and the phones' sync logs live on their own page, and
        this is the only way there: it is not in the navigation.
      */}
      <div className="border-border-base mt-8 border-t pt-6">
        <ButtonLink href="/reports/system-performance" variant="secondary">
          System performance
        </ButtonLink>
      </div>
    </>
  );
}

type ExportFormat = "xlsx" | "pdf" | "csv";

const FORMAT_LABEL: Record<ExportFormat, string> = { xlsx: "Excel", pdf: "PDF", csv: "CSV" };

/**
 * Excel first and filled: it is the formatted workbook most people want. The
 * hidden words keep each link's name whole for screen readers ("Download
 * Excel for Pet register") while the button itself stays short.
 */
function DownloadLinks({
  name,
  href,
  formats,
}: {
  name: string;
  href: (format: ExportFormat) => string;
  formats: ExportFormat[];
}) {
  return (
    <div className="flex shrink-0 flex-wrap gap-2">
      {formats.map((format, i) => (
        <a
          key={format}
          href={href(format)}
          download
          className={
            i === 0
              ? "bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium"
              : "border-border-strong bg-surface-raised hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
          }
        >
          <span className="sr-only">Download </span>
          {FORMAT_LABEL[format]}
          <span className="sr-only"> for {name}</span>
        </a>
      ))}
    </div>
  );
}
