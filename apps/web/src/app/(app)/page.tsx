import Link from "next/link";
import { Badge, ButtonLink, Card, PageHeader, SectionLabel } from "@/components/ui/primitives";
import { ChevronRightMark } from "@/components/ui/icons";
import { getDashboardCounts, listRecentScans } from "@/lib/data/repository";
import { can, ROLE_LABELS, pilotTimestampOf } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";
import type { ScanResult } from "@identipet/domain";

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

/**
 * One figure in the overview strip.
 *
 * Deliberately NOT a card. Five equal cards in a row is the default dashboard
 * shape and it reads as five equally important things, which these are not —
 * they are one continuous instrument panel. Rules between them do the
 * separating that boxes were doing, at a fraction of the visual weight.
 *
 * The figure is set in the same family as the rest of the interface, at a size
 * that lets the whole row be read in one pass. It is NOT set in mono: mono is
 * reserved here for things read character by character — a tag token, a digest,
 * a coordinate — and a count is read as a quantity. `tabular-nums` gives the
 * column the stability that was the real reason to reach for mono, without the
 * second typeface or the slashed zero that makes a count of none look like a
 * code.
 */
function Stat({ label, value, emphasis }: { label: string; value: number; emphasis?: boolean }) {
  /*
    Even padding on every cell, including the first.

    This carried `first:pl-0` so the leading label would sit flush with the
    card edge. But `first:` matches the first child of the GRID, not the first
    cell of each row — and the grid wraps to two columns on a phone and three
    on a tablet. Every other row-leading tile kept its inset, so "Owners" was
    the only label out of line with the column directly beneath it.

    Doing it per row would take a different nth-child rule at each of the three
    breakpoints, all of which silently stop matching the day the column counts
    change. Sixteen pixels of flush alignment is not worth a rule that can only
    ever be wrong quietly.
  */
  return (
    <div className="min-w-0 px-4 py-3.5 sm:px-5">
      <p className="text-text-subtle text-[0.6875rem] font-semibold tracking-[0.12em] uppercase">
        {label}
      </p>
      <p
        className={`mt-1.5 text-[1.75rem] leading-none font-semibold tracking-tight tabular-nums ${
          emphasis && value > 0
            ? "text-warning"
            : value === 0
              ? // Zero is a fact, not a finding. Muting it lets the eye skip
                // straight to the figures that have something in them.
                "text-text-subtle"
              : "text-text"
        }`}
      >
        {value}
      </p>
    </div>
  );
}

export default async function DashboardPage() {
  const viewer = await getViewer();
  if (!viewer) return null;

  const [counts, scans] = await Promise.all([getDashboardCounts(), listRecentScans(6)]);

  const isField = viewer.role === "field_personnel";

  return (
    <>
      <PageHeader
        title={`Good day, ${viewer.profile.displayName.split(" ")[0]}`}
        description={`Signed in as ${ROLE_LABELS[viewer.role]}.`}
        actions={<ButtonLink href="/scan">Scan a tag</ButtonLink>}
      />

      <section aria-labelledby="overview" className="mb-6">
        <h2 id="overview" className="sr-only">
          Overview
        </h2>
        <Card className="!p-0" elevation="resting">
          <div className="divide-border-base grid grid-cols-2 divide-x divide-y sm:grid-cols-3 lg:grid-cols-5 lg:divide-y-0">
            <Stat label="Owners" value={counts.owners} />
            <Stat label="Pets" value={counts.pets} />
            <Stat label="Active tags" value={counts.activeTags} />
            {/* The only figure that is a call to action rather than a fact:
                it goes amber the moment there is anything in it. */}
            <Stat label="Awaiting check" value={counts.pendingVerification} emphasis />
            <Stat label="Scans today" value={counts.scansToday} />
          </div>
        </Card>
      </section>

      {/*
        Asymmetric on purpose. Quick actions is a short fixed list; recent scans
        is a live feed that benefits from the room. Two equal columns would say
        they matter equally, and they do not.
      */}
      <div className="grid items-start gap-5 lg:grid-cols-12">
        <section aria-labelledby="quick-actions" className="lg:col-span-5">
          <SectionLabel id="quick-actions">Quick actions</SectionLabel>
          <Card className="!p-0" elevation="resting">
            <ul className="divide-border-base divide-y text-sm">
              <li>
                <Link
                  href="/scan"
                  className="group hover:bg-surface-sunken flex min-h-12 items-center gap-3 px-4 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
                >
                  <span className="text-text group-hover:text-primary font-medium transition-colors">
                    Identify a pet by collar tag
                  </span>
                  <ChevronRightMark
                    size={16}
                    className="text-text-subtle group-hover:text-primary ml-auto shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                  />
                </Link>
              </li>
              <li>
                <Link
                  href="/pets"
                  className="group hover:bg-surface-sunken flex min-h-12 items-center gap-3 px-4 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
                >
                  <span className="text-text group-hover:text-primary font-medium transition-colors">
                    Browse registered pets
                  </span>
                  <ChevronRightMark
                    size={16}
                    className="text-text-subtle group-hover:text-primary ml-auto shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                  />
                </Link>
              </li>
              <li>
                <Link
                  href="/owners"
                  className="group hover:bg-surface-sunken flex min-h-12 items-center gap-3 px-4 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
                >
                  <span className="text-text group-hover:text-primary font-medium transition-colors">
                    Browse owners and households
                  </span>
                  <ChevronRightMark
                    size={16}
                    className="text-text-subtle group-hover:text-primary ml-auto shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                  />
                </Link>
              </li>
              {can(viewer, "view_aggregate_map") ? (
                <li>
                  <Link
                    href="/map"
                    className="group hover:bg-surface-sunken flex min-h-12 items-center gap-3 px-4 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
                  >
                    <span className="text-text group-hover:text-primary font-medium transition-colors">
                      Open the household map
                    </span>
                    <ChevronRightMark
                      size={16}
                      className="text-text-subtle group-hover:text-primary ml-auto shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                    />
                  </Link>
                </li>
              ) : null}
              {can(viewer, "export_reports") ? (
                <li>
                  <Link
                    href="/reports"
                    className="group hover:bg-surface-sunken flex min-h-12 items-center gap-3 px-4 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
                  >
                    <span className="text-text group-hover:text-primary font-medium transition-colors">
                      Export a CSV report
                    </span>
                    <ChevronRightMark
                      size={16}
                      className="text-text-subtle group-hover:text-primary ml-auto shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                    />
                  </Link>
                </li>
              ) : null}
            </ul>

            {isField ? (
              <p className="border-border-base text-text-muted border-t px-4 py-3 text-xs leading-relaxed">
                As Field Personnel you can scan tags, view registration and vaccination status, and
                capture new registration drafts. Exact household contact details become visible only
                after a successful scan of that household&rsquo;s pet.
              </p>
            ) : null}
          </Card>
        </section>

        <section aria-labelledby="recent-scans" className="lg:col-span-7">
          <SectionLabel id="recent-scans">Recent scans</SectionLabel>
          <Card className="!p-0" elevation="resting">
            <ul className="divide-border-base divide-y text-sm">
              {scans.map((scan) => (
                <li key={scan.id} className="flex min-h-12 items-center gap-3 px-4 py-2.5">
                  <Badge tone={SCAN_RESULT_TONE[scan.result]}>
                    {SCAN_RESULT_LABEL[scan.result]}
                  </Badge>
                  <time
                    dateTime={scan.occurredAt}
                    className="text-text-subtle ml-auto text-xs tabular-nums"
                  >
                    {pilotTimestampOf(scan.occurredAt) ?? scan.occurredAt}
                  </time>
                  {scan.source === "offline_queued" ? (
                    <Badge tone="info">Queued offline</Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          </Card>
        </section>
      </div>
    </>
  );
}
