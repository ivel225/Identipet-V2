import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { EmptyState, PermissionDeniedState } from "@/components/ui/states";
import { Pagination } from "@/components/ui/pagination";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import {
  canReadMobileSyncLogs,
  listMobileSyncLogsPage,
  MOBILE_SYNC_LOG_STATUSES,
  mobileSyncLogFilterParams,
  parseMobileSyncLogFilters,
  SyncLogStaffUnavailable,
  type MobileSyncLogRow,
} from "@/lib/reports/mobile-sync-logs";
import { getViewer } from "@/lib/session/viewer";
import { SYNC_LOG_PATH } from "@identipet/domain";

export const metadata = { title: "Mobile sync logs" };

const INPUT =
  "border-border-strong bg-surface-raised mt-1 min-h-11 w-full rounded-lg border px-3 py-2 text-sm";

const STATUS_TONE: Record<string, "neutral" | "success" | "warning" | "danger" | "info"> = {
  open: "info",
  complete: "success",
  nothing_to_sync: "neutral",
  incomplete: "warning",
  pending: "warning",
  syncing: "info",
  synced: "success",
  failed: "danger",
};

function label(value: string): string {
  const words = value.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** UTC, to the minute, because the filters are UTC dates. */
function utc(value: string | number | null | undefined): string {
  if (typeof value !== "string" || value === "") return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function seconds(ms: string | number | null | undefined): string {
  if (ms === null || ms === undefined || ms === "") return "—";
  const value = Number(ms);
  return Number.isFinite(value) ? `${(value / 1000).toFixed(1)} s` : "—";
}

function LogTable({ rows }: { rows: MobileSyncLogRow[] }) {
  return (
    /*
      Scrollable on a phone, so it is a focusable region with a name; without
      the tab stop a keyboard user cannot reach the right-hand columns.
    */
    <Card
      className="overflow-x-auto p-0"
      tabIndex={0}
      role="region"
      aria-label="Sync logs, scrollable"
    >
      <table className="w-full min-w-[52rem] text-sm">
        <caption className="sr-only">Uploaded mobile sync logs, newest upload first</caption>
        <thead>
          <tr className="border-border-base text-text-subtle border-b text-left text-xs uppercase">
            {[
              "Uploaded (UTC)",
              "Staff",
              "Kind",
              "Status",
              "Record type",
              "Attempts",
              "Saved on phone",
              "Sync finished",
              "Reconnect delay",
            ].map((heading) => (
              <th key={heading} scope="col" className="px-4 py-2 font-medium">
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-border-base divide-y">
          {rows.map((row) => {
            const status = String(row.status ?? "");
            return (
              <tr key={`${row.log_kind}:${row.entry_id}:${row.uploaded_at}`}>
                <td className="px-4 py-2 tabular-nums">{utc(row.uploaded_at)}</td>
                <td className="px-4 py-2">{row.staff_name ?? "—"}</td>
                <td className="px-4 py-2">{row.log_kind === "run" ? "Reconnect run" : "Record"}</td>
                <td className="px-4 py-2">
                  <Badge tone={STATUS_TONE[status] ?? "neutral"}>{label(status)}</Badge>
                </td>
                <td className="text-text-muted px-4 py-2">
                  {row.entity ? label(String(row.entity)) : "—"}
                </td>
                <td className="px-4 py-2 tabular-nums">
                  {row.log_kind === "run"
                    ? `${row.confirmed_count ?? 0} of ${row.backlog_count ?? 0}`
                    : (row.attempt_count ?? "—")}
                </td>
                <td className="px-4 py-2 tabular-nums">
                  {utc(row.local_saved_at ?? row.run_created_at)}
                </td>
                <td className="px-4 py-2 tabular-nums">{utc(row.sync_finished_at)}</td>
                <td className="px-4 py-2 tabular-nums">{seconds(row.reconnect_delay_ms)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

export default async function MobileSyncLogsPage({ searchParams }: PageProps<"/audit/sync-logs">) {
  // Decided before anything streams: the same rule as the CSV route.
  const viewer = await getViewer();
  if (!canReadMobileSyncLogs(viewer)) {
    return <PermissionDeniedState what="mobile sync logs" />;
  }

  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (key === "page" || key === "pageSize") continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string" && item !== "") query.append(key, item);
    }
  }
  const parsed = parseMobileSyncLogFilters(query);
  const filters = parsed.ok ? parsed.filters : {};
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);

  let result: Awaited<ReturnType<typeof listMobileSyncLogsPage>> | null = null;
  let failure: string | null = parsed.ok ? null : parsed.message;
  if (parsed.ok) {
    try {
      result = await listMobileSyncLogsPage(parsed.filters, { page, pageSize });
    } catch (error) {
      failure =
        error instanceof SyncLogStaffUnavailable
          ? error.message
          : "Sync logs are unavailable. Try again later.";
    }
  }

  const filterParams = mobileSyncLogFilterParams(filters);
  const csvQuery = new URLSearchParams();
  for (const [key, value] of Object.entries(filterParams)) if (value) csvQuery.set(key, value);
  const csvHref = csvQuery.size ? `${SYNC_LOG_PATH}?${csvQuery.toString()}` : SYNC_LOG_PATH;

  return (
    <>
      <PageHeader
        parent={{ href: "/audit", label: "Scan & audit log" }}
        title="Mobile sync logs"
        description="Sync timing, status and attempts sent automatically by the field app. No record contents are stored."
      />

      <Card>
        <form className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] sm:items-end">
          {pageSize ? <input type="hidden" name="pageSize" value={pageSize} /> : null}
          <div>
            <label htmlFor="sync-staff" className="text-sm font-medium">
              Staff name
            </label>
            <input
              id="sync-staff"
              name="staff"
              type="search"
              maxLength={120}
              defaultValue={filters.staff ?? ""}
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor="sync-status" className="text-sm font-medium">
              Status
            </label>
            <select
              id="sync-status"
              name="status"
              defaultValue={filters.status ?? ""}
              className={INPUT}
            >
              <option value="">Any status</option>
              {MOBILE_SYNC_LOG_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {label(status)}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="sync-from" className="text-sm font-medium">
              Uploaded from (UTC)
            </label>
            <input
              id="sync-from"
              name="from"
              type="date"
              defaultValue={filters.from ?? ""}
              className={INPUT}
            />
          </div>
          <div>
            <label htmlFor="sync-to" className="text-sm font-medium">
              Uploaded before (UTC)
            </label>
            <input
              id="sync-to"
              name="to"
              type="date"
              defaultValue={filters.to ?? ""}
              className={INPUT}
            />
          </div>
          <button
            type="submit"
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 rounded-lg px-4 py-2 text-sm font-medium"
          >
            Apply filters
          </button>
        </form>
        <p className="text-text-muted mt-3 text-sm">
          The field app does not send a device identifier. Filter by staff member instead.
        </p>
        {result && !result.staffNames ? (
          <p className="text-warning mt-2 text-sm">
            Staff names appear once database update 067 is applied.
          </p>
        ) : null}
        {failure ? (
          <p className="text-danger mt-3 text-sm font-medium" role="alert">
            {failure}
          </p>
        ) : null}
      </Card>

      {result ? (
        <section className="mt-4" aria-label="Uploaded sync logs">
          <div className="mb-3 flex justify-end">
            <a
              href={csvHref}
              download
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium"
            >
              Download CSV
            </a>
          </div>
          {result.page.total === 0 ? (
            <EmptyState
              title="No sync logs match"
              description="Phones send their sync logs after they reconnect. Widen the filters to see more."
            />
          ) : (
            <>
              <LogTable rows={result.page.rows} />
              <Pagination
                page={result.page}
                base="/audit/sync-logs"
                params={{ ...filterParams, pageSize: pageSize ? String(pageSize) : undefined }}
                noun={{ one: "sync log", many: "sync logs" }}
              />
            </>
          )}
        </section>
      ) : null}
    </>
  );
}
