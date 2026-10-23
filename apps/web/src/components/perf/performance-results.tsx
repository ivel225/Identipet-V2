import { Card } from "@/components/ui/primitives";
import {
  PERFORMANCE_DAY_CHOICES,
  PERFORMANCE_OPERATION_LABELS,
  PERFORMANCE_OPERATIONS,
  PERFORMANCE_PLATFORM_LABELS,
  PERFORMANCE_PLATFORMS,
  PERFORMANCE_RETENTION_DAYS,
  PERFORMANCE_STATUS_LABELS,
  PERFORMANCE_STATUSES,
  TECHNICAL_FAILURES,
  performanceFilterQuery,
  type PerformanceFilters,
  type PerformanceOverview,
  type SplitStats,
  type TimingStats,
} from "@identipet/domain";

/**
 * The scan performance overview, on the Reports page.
 *
 * Every real scan is timed automatically (no switch); this is what those
 * timings say about the system. For each timing: how many scans it is drawn
 * from, the median (p50 — half of scans are faster) and the 95th percentile
 * (p95 — the slow end). Medians and p95s, not averages: one scan stuck on a
 * dead signal would drag an average without saying anything about the rest.
 *
 * The retrievals happen inside the response, so the rows are never added up.
 * Saved-copy displays, failures and interrupted scans are kept out of the
 * live figures and shown on their own.
 *
 * The tables scroll inside their own box on a phone: `contain: inline-size`
 * stops their width reaching up through the page (`<main>` is a flex item),
 * and `relative` contains any absolutely positioned screen-reader text.
 */

const SMALL_SAMPLE = 20;
const SELECT =
  "border-border-strong bg-surface-raised min-h-11 w-full rounded-lg border px-3 py-2 text-sm";
const NUM = "py-2.5 pr-3 text-right tabular-nums";

const ms = (value: number | null) => (value === null ? "—" : `${value.toFixed(1)} ms`);

/** A request's total, then the network, server and database shares beneath it. */
function SplitRows({ name, note, split }: { name: string; note: string; split: SplitStats }) {
  return (
    <>
      <TimingRow name={name} note={note} stats={split.total} />
      <TimingRow
        part
        name="Network"
        note="Device to server and back (the total less the server)"
        stats={split.network}
      />
      <TimingRow part name="Server" note="The server's whole handling" stats={split.server} />
      <TimingRow
        part
        name="Database"
        note="Part of the server's time: queries and the hop to them"
        stats={split.database}
      />
    </>
  );
}

function TimingRow({
  name,
  note,
  stats,
  part = false,
}: {
  name: string;
  note?: string;
  stats: TimingStats;
  /** A share of the request above it: indented, lighter. */
  part?: boolean;
}) {
  return (
    <tr className={part ? "text-text-muted" : ""}>
      <th
        scope="row"
        className={`py-2.5 pr-3 text-left ${part ? "pl-5 font-normal" : "font-medium"}`}
      >
        {part ? <span aria-hidden="true">↳ </span> : null}
        {name}
        {note ? <span className="text-text-muted block text-xs font-normal">{note}</span> : null}
      </th>
      <td className={NUM}>
        {stats.count}
        {stats.count > 0 && stats.count < SMALL_SAMPLE ? (
          <span className="text-warning block text-xs font-medium">few scans</span>
        ) : null}
      </td>
      <td className={NUM}>{ms(stats.p50)}</td>
      <td className={NUM}>{ms(stats.p95)}</td>
    </tr>
  );
}

function Tile({ label, value, warn = false }: { label: string; value: number; warn?: boolean }) {
  return (
    <div className="border-border-base rounded-xl border p-3">
      <p className="text-text-subtle text-xs font-medium">{label}</p>
      <p
        className={`mt-1 text-2xl font-semibold tabular-nums ${
          warn && value > 0 ? "text-warning" : value === 0 ? "text-text-subtle" : ""
        }`}
      >
        {value}
      </p>
    </div>
  );
}

export function ScanPerformanceOverview({
  overview,
  filters,
  labels,
  keep,
}: {
  overview: PerformanceOverview;
  filters: PerformanceFilters;
  /** Test labels seen in the period, for the label filter. */
  labels: string[];
  /** The page's other filters, carried through this form unchanged. */
  keep: Record<string, string>;
}) {
  const displayed = overview.outcomes.success + overview.outcomes.success_saved_copy;
  const technical = TECHNICAL_FAILURES.reduce((sum, s) => sum + overview.outcomes[s], 0);
  const answeredOther =
    overview.outcomes.no_pet + overview.outcomes.malformed + overview.outcomes.refused;
  const exportHref = `/api/performance/export?${performanceFilterQuery(filters)}`;

  return (
    <section
      aria-labelledby="scan-performance"
      className="mt-8 min-w-0"
      data-testid="scan-performance"
    >
      <h2 id="scan-performance" className="text-base font-semibold">
        System performance overview
      </h2>
      <p className="text-text-muted mt-1 max-w-[65ch] text-sm">
        Scans, opening a pet, saving a record and the phone&rsquo;s sync are timed automatically on
        the website and the phone app. Each request is split into the network, the server and the
        database; <strong>response</strong> is from the action to the result on screen and already
        includes its requests, so rows are never added up. Kept for {PERFORMANCE_RETENTION_DAYS}{" "}
        days; no names, tag codes or staff are recorded.
      </p>

      <Card className="mt-3">
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1fr_auto] lg:items-end">
          {Object.entries(keep).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <div>
            <label htmlFor="perf-days" className="text-sm font-medium">
              Period
            </label>
            <select
              id="perf-days"
              name="days"
              defaultValue={filters.days}
              className={`${SELECT} mt-1`}
            >
              {PERFORMANCE_DAY_CHOICES.map((days) => (
                <option key={days} value={days}>
                  {days === 1 ? "Last 24 hours" : `Last ${days} days`}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="perf-platform" className="text-sm font-medium">
              Platform
            </label>
            <select
              id="perf-platform"
              name="platform"
              defaultValue={filters.platform ?? ""}
              className={`${SELECT} mt-1`}
            >
              <option value="">Website and phone</option>
              {PERFORMANCE_PLATFORMS.map((p) => (
                <option key={p} value={p}>
                  {PERFORMANCE_PLATFORM_LABELS[p]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="perf-operation" className="text-sm font-medium">
              Operation
            </label>
            <select
              id="perf-operation"
              name="operation"
              defaultValue={filters.operation ?? ""}
              className={`${SELECT} mt-1`}
            >
              <option value="">All operations</option>
              {PERFORMANCE_OPERATIONS.map((o) => (
                <option key={o} value={o}>
                  {PERFORMANCE_OPERATION_LABELS[o]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="perf-label" className="text-sm font-medium">
              Test label
            </label>
            <select
              id="perf-label"
              name="label"
              defaultValue={filters.label ?? ""}
              className={`${SELECT} mt-1`}
            >
              <option value="">All scans</option>
              {labels.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 rounded-lg px-4 py-2 text-sm font-medium"
          >
            Apply filters
            <span className="sr-only"> for scan performance</span>
          </button>
        </form>
      </Card>

      {overview.attempts === 0 ? (
        <Card className="mt-3">
          <p className="text-text-muted text-sm">
            No scans in this period yet. Timings appear here as the website and phone app are used.
          </p>
        </Card>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-5" data-testid="perf-tiles">
            <Tile label="Operations" value={overview.attempts} />
            <Tile label="Completed" value={displayed} />
            <Tile label="Technical failures" value={technical} warn />
            <Tile label="No pet / refused" value={answeredOther} />
            <Tile label="Interrupted" value={overview.interrupted} />
          </div>

          <Card className="mt-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Timings</h3>
              <a
                href={exportHref}
                download
                className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-4 text-sm font-medium"
              >
                Download CSV
                <span className="sr-only"> for scan performance timings</span>
              </a>
            </div>
            <div
              className="relative mt-2 overflow-x-auto [contain:inline-size]"
              tabIndex={0}
              role="region"
              aria-label="Scan timings"
            >
              <table className="w-full min-w-[36rem] text-sm" data-testid="perf-timings">
                <caption className="sr-only">
                  Timings: how many operations each is drawn from, the median and the 95th
                  percentile
                </caption>
                <thead>
                  <tr className="border-border-base text-text-subtle border-b text-left text-xs">
                    <th scope="col" className="py-2.5 pr-3 font-medium">
                      Measurement
                    </th>
                    <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                      Scans timed
                    </th>
                    <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                      Median (p50)
                    </th>
                    <th scope="col" className="py-2.5 pr-3 text-right font-medium">
                      Slowest 5% (p95)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-border-base divide-y">
                  <TimingRow
                    name="NFC wait"
                    note="Scan pressed to tag read — includes the person, not in the response"
                    stats={overview.nfcWait}
                  />
                  <SplitRows
                    name="Tag lookup"
                    note="Data retrieval, wherever the server answered"
                    split={overview.live.lookup}
                  />
                  <SplitRows
                    name="Pet record"
                    note="Data retrieval, after a scan or opening a pet"
                    split={overview.live.record}
                  />
                  <SplitRows
                    name="Save or sync request"
                    note="A record saved, or the phone's queue sent"
                    split={overview.live.write}
                  />
                  <TimingRow
                    name="Response"
                    note="Action to result on screen, live"
                    stats={overview.live.response}
                  />
                  <TimingRow
                    name="Response from saved copy"
                    note="Phone with no signal"
                    stats={overview.savedCopy}
                  />
                  <TimingRow
                    name="Failure or no-pet feedback"
                    note="Scan to the message shown"
                    stats={overview.feedback}
                  />
                </tbody>
              </table>
            </div>
          </Card>

          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <Card>
              <h3 className="text-sm font-semibold">Outcomes</h3>
              <ul className="divide-border-base mt-2 divide-y text-sm" data-testid="perf-outcomes">
                {PERFORMANCE_STATUSES.map((status) => (
                  <li key={status} className="flex justify-between gap-3 py-2">
                    <span>{PERFORMANCE_STATUS_LABELS[status]}</span>
                    <span className="tabular-nums">{overview.outcomes[status]}</span>
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <h3 className="text-sm font-semibold">By day</h3>
              <div
                className="relative mt-2 overflow-x-auto [contain:inline-size]"
                tabIndex={0}
                role="region"
                aria-label="Scan performance by day"
              >
                <table className="w-full min-w-[28rem] text-sm" data-testid="perf-days">
                  <caption className="sr-only">Scans and response times for each day</caption>
                  <thead>
                    <tr className="border-border-base text-text-subtle border-b text-left text-xs">
                      <th scope="col" className="py-2 pr-3 font-medium">
                        Date
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">
                        Scans
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">
                        Failures
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">
                        Response p50
                      </th>
                      <th scope="col" className="py-2 pr-3 text-right font-medium">
                        p95
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-border-base divide-y">
                    {[...overview.days].reverse().map((day) => (
                      <tr key={day.date}>
                        <th scope="row" className="py-2 pr-3 text-left font-medium tabular-nums">
                          {day.date}
                        </th>
                        <td className="py-2 pr-3 text-right tabular-nums">{day.attempts}</td>
                        <td
                          className={`py-2 pr-3 text-right tabular-nums ${
                            day.technicalFailures > 0 ? "text-warning font-medium" : ""
                          }`}
                        >
                          {day.technicalFailures}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {ms(day.response.p50)}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">
                          {ms(day.response.p95)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        </>
      )}
    </section>
  );
}
