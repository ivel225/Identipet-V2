import type { ReactNode } from "react";
import Link from "next/link";
import { CollarIllustration } from "@/components/dashboard/collar-illustration";
import { Sparkline } from "@/components/dashboard/sparkline";
import { Icon, type Glyph } from "@/components/shell/icons";
import { Badge, ButtonLink } from "@/components/ui/primitives";
import { getDashboardCounts, listRecentScans } from "@/lib/data/repository";
import { can, pilotDateOf, pilotTimestampOf, pilotToday, ROLE_LABELS } from "@identipet/domain";
import type { ScanResult } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";
import { greetingName } from "@/lib/session/greeting-name";

export const metadata = { title: "Dashboard" };

const SCAN_RESULT_LABEL: Record<ScanResult, string> = {
  known: "Resolved",
  unknown: "Unknown tag",
  inactive: "Inactive tag",
  unauthorized: "Not permitted",
  malformed: "Unreadable tag",
  rate_limited: "Rate limited",
  unassigned: "Unlinked stock tag",
};

const SCAN_RESULT_TONE = {
  known: "success",
  unknown: "warning",
  inactive: "warning",
  unauthorized: "danger",
  malformed: "danger",
  rate_limited: "danger",
  unassigned: "neutral",
} as const;

/** The micro-label voice, for the phone's tiles. */
const LABEL = "text-[0.6875rem] font-semibold tracking-[0.12em] uppercase";

type RecentScan = Awaited<ReturnType<typeof listRecentScans>>[number];

/**
 * Scans on each of the last `days` days, in the pilot's own time zone, oldest
 * first. Counted from the recent-scan feed the page already reads, so the
 * phone's trend line costs no extra query; it is a shape, and the figure beside
 * it is the exact count.
 */
function scansPerDay(scans: RecentScan[], days: number): number[] {
  // Whole days back from now, each named on the pilot's clock. The pilot's
  // zone keeps no daylight saving, so a day is always 86,400,000 ms there.
  const now = Date.now();
  const keys = Array.from({ length: days }, (_, i) =>
    pilotToday(now - (days - 1 - i) * 86_400_000),
  );

  const counts = new Map(keys.map((key) => [key, 0]));
  for (const scan of scans) {
    const day = pilotDateOf(scan.occurredAt);
    if (day && counts.has(day)) counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  return keys.map((key) => counts.get(key) ?? 0);
}

/** A card's own heading: a short sentence naming the section. */
function CardHeading({ id, children }: { id: string; children: ReactNode }) {
  return (
    <h2 id={id} className="text-[1.0625rem] font-semibold tracking-tight">
      {children}
    </h2>
  );
}

/** The small square link in a card's corner, to the full list behind it. */
function CornerLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      aria-label={label}
      className="border-border-base text-text-muted hover:bg-surface-sunken hover:text-text grid size-9 shrink-0 place-items-center rounded-lg border transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
    >
      <Icon name="arrow-up-right" className="size-4" />
    </Link>
  );
}

/** One figure on the phone. Amber, with a word of what to do, only when it is a call to act. */
function StatTile({
  label,
  value,
  glyph,
  warn = false,
  note,
}: {
  label: string;
  value: number;
  glyph: Glyph;
  warn?: boolean;
  note?: string;
}) {
  return (
    <div
      className={`rounded-2xl border p-4 ${
        warn ? "border-warning/45 bg-warning-soft" : "border-border-base bg-surface-raised"
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <p className={`${LABEL} ${warn ? "text-warning" : "text-text-subtle"}`}>{label}</p>
        <Icon
          name={glyph}
          className={`size-5 shrink-0 ${warn ? "text-warning" : "text-text-subtle"}`}
        />
      </div>
      <p className="mt-2 flex flex-wrap items-baseline gap-x-2">
        <span
          className={`text-[2rem] leading-none font-semibold tracking-tight tabular-nums ${
            warn ? "text-warning" : value === 0 ? "text-text-subtle" : "text-text"
          }`}
        >
          {value}
        </span>
        {warn && note ? <span className="text-warning text-xs font-medium">{note}</span> : null}
      </p>
    </div>
  );
}

/** One count in the desktop registry card. */
function OverviewRow({ glyph, label, value }: { glyph: Glyph; label: string; value: number }) {
  return (
    <li className="flex items-center gap-4 py-3.5">
      <span className="bg-surface-sunken text-primary grid size-11 shrink-0 place-items-center rounded-xl">
        <Icon name={glyph} className="size-5.5" />
      </span>
      <span className="text-text-muted text-sm">{label}</span>
      <span
        className={`ml-auto text-[1.75rem] leading-none font-semibold tracking-tight tabular-nums ${
          value === 0 ? "text-text-subtle" : ""
        }`}
      >
        {value}
      </span>
    </li>
  );
}

function QuickAction({
  href,
  glyph,
  label,
  className = "",
}: {
  href: string;
  glyph: Glyph;
  label: string;
  className?: string;
}) {
  return (
    <li className={className}>
      <Link
        href={href}
        className="group hover:bg-surface-sunken flex min-h-14 items-center gap-3.5 px-4 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
      >
        <Icon
          name={glyph}
          className="text-text-muted group-hover:text-primary size-5 shrink-0 transition-colors"
        />
        <span className="text-sm font-medium">{label}</span>
        <Icon
          name="chevron-right"
          className="text-text-subtle group-hover:text-primary ml-auto size-4 shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
        />
      </Link>
    </li>
  );
}

/**
 * The dashboard.
 *
 * Two arrangements of the same facts. A phone leads with the greeting and the
 * scan button — the one thing somebody at a doorstep opens this for — then the
 * figures as tiles. A desktop leads with the title and the two actions, then
 * the identification card, the register and the scan status side by side, and
 * the scan feed beside the quick actions. Each arrangement is hidden at the
 * other's breakpoint, so each has exactly one level-one heading on screen.
 */
export default async function DashboardPage() {
  const viewer = await getViewer();
  if (!viewer) return null;

  const [counts, scans] = await Promise.all([getDashboardCounts(), listRecentScans(200)]);

  const recent = scans.slice(0, 5);
  const week = scansPerDay(scans, 7);
  const name = viewer.profile.displayName;
  const firstName = greetingName(name);
  const pending = counts.pendingVerification;

  const isField = viewer.role === "field_personnel";
  const mayExport = can(viewer, "export_reports");
  const mayMap = can(viewer, "view_aggregate_map");
  const mayAudit = can(viewer, "view_audit_log");

  return (
    <>
      {/* Phone: the greeting, and the action somebody opens this for. */}
      <div className="mb-5 lg:hidden">
        <h1 className="text-[1.875rem] leading-tight font-semibold tracking-tight">
          Good day, {firstName}
        </h1>
        <p className="text-text-muted mt-1 text-sm">{ROLE_LABELS[viewer.role]} console</p>
        <Link
          href="/scan"
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover mt-5 flex min-h-14 w-full items-center justify-center gap-2.5 rounded-2xl text-[1.0625rem] font-semibold transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.99]"
        >
          <Icon name="nfc" className="size-5.5" strokeWidth={2} />
          Scan a tag
        </Link>
      </div>

      {/* Desktop: the title and the two actions. */}
      <div className="mb-6 hidden flex-wrap items-center justify-between gap-4 lg:flex">
        <h1 className="text-[2rem] leading-none font-semibold tracking-tight">Dashboard</h1>
        <div className="flex flex-wrap items-center gap-3">
          {mayExport ? (
            <ButtonLink href="/reports" variant="secondary">
              <Icon name="download" className="size-4.5" />
              Export CSV
            </ButtonLink>
          ) : null}
          <ButtonLink href="/scan">
            <Icon name="target" className="size-4.5" />
            Scan a tag
          </ButtonLink>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-12 xl:gap-5">
        {/* ---------------- Phone: figures as tiles ---------------- */}
        <section aria-labelledby="overview-phone" className="lg:hidden">
          <h2 id="overview-phone" className="sr-only">
            Overview
          </h2>
          <div className="grid grid-cols-2 gap-3">
            <StatTile label="Owners" value={counts.owners} glyph="owners" />
            <StatTile label="Pets" value={counts.pets} glyph="pets" />
            <StatTile label="Active tags" value={counts.activeTags} glyph="tags" />
            <StatTile
              label="Awaiting check"
              value={pending}
              glyph="alert"
              warn={pending > 0}
              note="Needs review"
            />
            <div className="border-border-base bg-surface-raised relative col-span-2 overflow-hidden rounded-2xl border p-4">
              <p className={`${LABEL} text-text-subtle`}>Scans today</p>
              <p
                className={`mt-2 text-[2rem] leading-none font-semibold tracking-tight tabular-nums ${
                  counts.scansToday === 0 ? "text-text-subtle" : ""
                }`}
              >
                {counts.scansToday}
              </p>
              {/* No line for a week of nothing: flat along the edge it reads as a stray rule. */}
              {week.some((count) => count > 0) ? (
                <Sparkline
                  values={week}
                  className="text-primary pointer-events-none absolute right-0 bottom-0 h-14 w-3/5"
                />
              ) : null}
              <p className="sr-only">
                Scans on each of the last seven days, oldest first: {week.join(", ")}.
              </p>
            </div>
          </div>
        </section>

        {/* ---------------- Desktop: identification ---------------- */}
        <Link
          href="/scan"
          className="group border-border-base bg-surface-raised hover:border-border-strong relative hidden min-h-[20rem] flex-col justify-end overflow-hidden rounded-2xl border p-6 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] lg:col-span-2 lg:flex xl:col-span-5"
        >
          <div aria-hidden="true" className="hero-glow absolute inset-0" />
          <span className="border-border-strong bg-surface text-text absolute top-5 left-5 rounded-md border px-2.5 py-1 text-[0.6875rem] font-semibold tracking-[0.12em] uppercase">
            Pet identification
          </span>
          <CollarIllustration className="text-primary absolute top-10 left-1/2 h-40 w-auto -translate-x-1/2 drop-shadow-[0_0_12px_color-mix(in_oklch,var(--primary-solid)_50%,transparent)]" />

          <div className="relative flex items-end justify-between gap-4">
            <div>
              <h2 className="text-[1.5rem] leading-tight font-semibold tracking-tight">
                Find a pet by its tag
              </h2>
              <p className="text-text-muted mt-1.5 text-sm">Open the scanner to identify a pet.</p>
            </div>
            <span
              aria-hidden="true"
              className="border-border-strong bg-surface group-hover:bg-surface-sunken grid size-10 shrink-0 place-items-center rounded-xl border transition-colors"
            >
              <Icon name="arrow-up-right" className="size-4.5" />
            </span>
          </div>
        </Link>

        {/* ---------------- Desktop: the register ---------------- */}
        <section
          aria-labelledby="registry-overview"
          className="border-border-base bg-surface-raised hidden rounded-2xl border p-5 lg:block xl:col-span-4"
        >
          <div className="flex items-center justify-between gap-3">
            <CardHeading id="registry-overview">Registry overview</CardHeading>
            <CornerLink href="/pets" label="Open the pet register" />
          </div>
          <ul className="divide-border-base mt-2 divide-y">
            <OverviewRow glyph="owners" label="Owners" value={counts.owners} />
            <OverviewRow glyph="pets" label="Pets" value={counts.pets} />
            <OverviewRow glyph="tags" label="Active tags" value={counts.activeTags} />
          </ul>
        </section>

        {/* ---------------- Desktop: scan status ---------------- */}
        <section
          aria-labelledby="scan-status"
          className="border-border-base bg-surface-raised hidden rounded-2xl border p-5 lg:block xl:col-span-3"
        >
          <CardHeading id="scan-status">Scan status</CardHeading>
          <div className="mt-5 flex items-center gap-4">
            <span
              className={`grid size-14 shrink-0 place-items-center rounded-2xl ${
                pending > 0 ? "bg-warning-soft text-warning" : "bg-surface-sunken text-text-subtle"
              }`}
            >
              <Icon name="clock" className="size-7" />
            </span>
            <div className="min-w-0">
              <p
                className={`text-[2.25rem] leading-none font-semibold tracking-tight tabular-nums ${
                  pending > 0 ? "text-warning" : "text-text-subtle"
                }`}
              >
                {pending}
              </p>
              <p className={`mt-1.5 text-sm ${pending > 0 ? "text-warning" : "text-text-muted"}`}>
                Awaiting check
              </p>
            </div>
          </div>
          <div className="border-border-base mt-5 flex items-center gap-4 border-t pt-5">
            <span className="bg-surface-sunken text-primary grid size-14 shrink-0 place-items-center rounded-2xl">
              <Icon name="file-list" className="size-7" />
            </span>
            <div className="min-w-0">
              <p
                className={`text-[2.25rem] leading-none font-semibold tracking-tight tabular-nums ${
                  counts.scansToday === 0 ? "text-text-subtle" : ""
                }`}
              >
                {counts.scansToday}
              </p>
              <p className="text-text-muted mt-1.5 text-sm">Scans today</p>
            </div>
          </div>
        </section>

        {/* ---------------- Recent scans ---------------- */}
        <section
          aria-labelledby="recent-scans"
          className="border-border-base bg-surface-raised rounded-2xl border p-5 max-lg:order-last lg:col-span-2 xl:col-span-7"
        >
          <div className="flex items-center justify-between gap-3">
            <CardHeading id="recent-scans">Recent scans</CardHeading>
            {mayAudit ? <CornerLink href="/audit" label="Open the scan and audit log" /> : null}
          </div>
          <table className="mt-3 w-full text-sm">
            <thead>
              <tr className="border-border-base text-text-subtle border-b text-left text-xs">
                <th scope="col" className="py-2.5 pr-3 font-medium">
                  Result
                </th>
                <th scope="col" className="py-2.5 pr-3 font-medium">
                  Date &amp; time
                </th>
                <th scope="col" className="hidden py-2.5 font-medium sm:table-cell">
                  Sync status
                </th>
              </tr>
            </thead>
            <tbody className="divide-border-base divide-y">
              {recent.length === 0 ? (
                <tr>
                  <td colSpan={3} className="text-text-muted py-6 text-center">
                    No scans recorded yet.
                  </td>
                </tr>
              ) : (
                recent.map((scan) => (
                  <tr key={scan.id}>
                    <td className="py-3 pr-3">
                      <Badge tone={SCAN_RESULT_TONE[scan.result]}>
                        {SCAN_RESULT_LABEL[scan.result]}
                      </Badge>
                    </td>
                    <td className="py-3 pr-3">
                      <time
                        dateTime={scan.occurredAt}
                        className="text-text-muted whitespace-nowrap tabular-nums"
                      >
                        {pilotTimestampOf(scan.occurredAt) ?? scan.occurredAt}
                      </time>
                    </td>
                    <td className="hidden py-3 sm:table-cell">
                      {scan.source === "offline_queued" ? (
                        <Badge tone="info">Queued offline</Badge>
                      ) : (
                        <>
                          <span aria-hidden="true" className="text-text-subtle">
                            —
                          </span>
                          <span className="sr-only">Sent directly</span>
                        </>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </section>

        {/* ---------------- Quick actions ---------------- */}
        <section
          aria-labelledby="quick-actions"
          className="border-border-base bg-surface-raised rounded-2xl border p-5 lg:col-span-2 xl:col-span-5"
        >
          <CardHeading id="quick-actions">Quick actions</CardHeading>
          <ul className="border-border-base divide-border-base mt-4 divide-y overflow-hidden rounded-xl border">
            {/* On a desktop the identification card above already does this. */}
            <QuickAction
              className="lg:hidden"
              href="/scan"
              glyph="nfc"
              label="Identify a pet by collar tag"
            />
            <QuickAction href="/pets" glyph="pets" label="Registered pets" />
            <QuickAction href="/owners" glyph="owners" label="Owners & households" />
            {mayMap ? <QuickAction href="/map" glyph="map" label="Household map" /> : null}
            {mayExport ? (
              <QuickAction href="/reports" glyph="reports" label="Export CSV report" />
            ) : null}
          </ul>

          {isField ? (
            <p className="text-text-muted mt-4 text-xs leading-relaxed">
              As Field Personnel you can scan tags, view registration and vaccination status, and
              capture new registration drafts. Exact household contact details become visible only
              after a successful scan of that household&rsquo;s pet.
            </p>
          ) : null}
        </section>
      </div>
    </>
  );
}
