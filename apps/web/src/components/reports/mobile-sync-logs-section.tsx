import { Badge, Card } from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import { Pagination } from "@/components/ui/pagination";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import {
  listMobileSyncLogsPage,
  MOBILE_SYNC_LOG_STATUSES,
  mobileSyncLogFilterParams,
  parseMobileSyncLogFilters,
  SyncLogStaffUnavailable,
  type MobileSyncLogRow,
} from "@/lib/reports/mobile-sync-logs";
import { SYNC_LOG_PATH } from "@identipet/domain";

/*
  The sync logs share a page with the scan performance overview, so their
  address parameters carry a prefix: each section's filters and paging survive
  a reload without resetting the other's. The export route keeps its own plain
  names; the mapping happens here, in one place.
*/
export const SYNC_LOG_PARAMS = {
  staff: "syncStaff",
  status: "syncStatus",
  from: "syncFrom",
  to: "syncTo",
} as const;
export const SYNC_LOG_PAGE_PARAM = "syncPage";
export const SYNC_LOG_PAGE_SIZE_PARAM = "syncPageSize";

type SearchParams = Record<string, string | string[] | undefined>;

/** The section's own parameters as they appear in the address. */
export function syncLogAddressParams(params: SearchParams): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const name of [
    ...Object.values(SYNC_LOG_PARAMS),
    SYNC_LOG_PAGE_PARAM,
    SYNC_LOG_PAGE_SIZE_PARAM,
  ]) {
    const value = params[name];
    if (typeof value === "string" && value !== "") kept[name] = value;
  }
  return kept;
}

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

/**
 * Mobile sync logs: filters, table, paging and downloads. The caller decides
 * who may see it (audit readers, never Field Personnel), as the export route
 * does.
 */
export async function MobileSyncLogsSection({
  params,
  base,
  keep,
}: {
  params: SearchParams;
  /** The page this section lives on, for its pager. */
  base: string;
  /** The page's other parameters, carried through this form and pager unchanged. */
  keep: Record<string, string>;
}) {
  const query = new URLSearchParams();
  for (const [key, name] of Object.entries(SYNC_LOG_PARAMS)) {
    const value = params[name];
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string" && item !== "") query.append(key, item);
    }
  }
  const parsed = parseMobileSyncLogFilters(query);
  const filters = parsed.ok ? parsed.filters : {};
  const page = pageParam(params[SYNC_LOG_PAGE_PARAM]);
  const pageSize = pageSizeParam(params[SYNC_LOG_PAGE_SIZE_PARAM]);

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

  const addressFilters: Record<string, string | undefined> = {};
  for (const [key, name] of Object.entries(SYNC_LOG_PARAMS)) {
    addressFilters[name] = filterParams[key];
  }

  return (
    <section aria-labelledby="mobile-sync-logs" className="mt-10" data-testid="mobile-sync-logs">
      <h2 id="mobile-sync-logs" className="text-base font-semibold">
        Mobile sync logs
      </h2>
      <p className="text-text-muted mt-1 max-w-[65ch] text-sm">
        Sync timing, status and attempts sent automatically by the field app. No record contents are
        stored.
      </p>

      <Card className="mt-3">
        <form className="grid gap-3 sm:grid-cols-[2fr_1fr_1fr_1fr_auto] sm:items-end">
          {Object.entries(keep).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {pageSize ? (
            <input type="hidden" name={SYNC_LOG_PAGE_SIZE_PARAM} value={pageSize} />
          ) : null}
          <div>
            <label htmlFor="sync-staff" className="text-sm font-medium">
              Staff name
            </label>
            <input
              id="sync-staff"
              name={SYNC_LOG_PARAMS.staff}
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
              name={SYNC_LOG_PARAMS.status}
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
              name={SYNC_LOG_PARAMS.from}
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
              name={SYNC_LOG_PARAMS.to}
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
            <span className="sr-only"> for mobile sync logs</span>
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
        <div className="mt-4" role="group" aria-label="Uploaded sync logs">
          <div className="mb-3 flex flex-wrap justify-end gap-2">
            <a
              href={`${csvHref}${csvQuery.size ? "&" : "?"}format=xlsx`}
              download
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium"
            >
              Download Excel
              <span className="sr-only"> for mobile sync logs</span>
            </a>
            <a
              href={`${csvHref}${csvQuery.size ? "&" : "?"}format=pdf`}
              download
              className="border-border-strong bg-surface-raised hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
            >
              Download PDF
              <span className="sr-only"> for mobile sync logs</span>
            </a>
            <a
              href={csvHref}
              download
              className="border-border-strong bg-surface-raised hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-4 text-sm font-medium"
            >
              Download CSV
              <span className="sr-only"> for mobile sync logs</span>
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
                base={base}
                pageParamName={SYNC_LOG_PAGE_PARAM}
                params={{
                  ...keep,
                  ...addressFilters,
                  [SYNC_LOG_PAGE_SIZE_PARAM]: pageSize ? String(pageSize) : undefined,
                }}
                noun={{ one: "sync log", many: "sync logs" }}
              />
            </>
          )}
        </div>
      ) : null}
    </section>
  );
}
