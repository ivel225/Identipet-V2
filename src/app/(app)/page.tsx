import Link from "next/link";
import { Badge, ButtonLink, Card, PageHeader } from "@/components/ui/primitives";
import { getDashboardCounts, listRecentScans } from "@/lib/data/repository";
import { can, ROLE_LABELS } from "@/lib/domain/capabilities";
import { getViewer } from "@/lib/session/viewer";
import type { ScanResult } from "@/lib/domain/types";

export const metadata = { title: "Dashboard" };

const SCAN_RESULT_LABEL: Record<ScanResult, string> = {
  known: "Resolved",
  unknown: "Unknown tag",
  inactive: "Inactive tag",
  unauthorized: "Not permitted",
  malformed: "Unreadable tag",
  rate_limited: "Rate limited",
};

const SCAN_RESULT_TONE = {
  known: "success",
  unknown: "warning",
  inactive: "warning",
  unauthorized: "danger",
  malformed: "danger",
  rate_limited: "danger",
} as const;

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <Card>
      <p className="text-text-subtle text-xs font-medium tracking-wide uppercase">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </Card>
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
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
          <Stat label="Owners" value={counts.owners} />
          <Stat label="Pets" value={counts.pets} />
          <Stat label="Active tags" value={counts.activeTags} />
          <Stat label="Awaiting check" value={counts.pendingVerification} />
          <Stat label="Scans today" value={counts.scansToday} />
        </div>
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="quick-actions">
          <h2 id="quick-actions" className="mb-2 text-sm font-semibold">
            Quick actions
          </h2>
          <Card>
            <ul className="space-y-2 text-sm">
              <li>
                <Link
                  href="/scan"
                  className="text-primary flex min-h-11 items-center hover:underline"
                >
                  Identify a pet by collar tag
                </Link>
              </li>
              <li>
                <Link
                  href="/pets"
                  className="text-primary flex min-h-11 items-center hover:underline"
                >
                  Browse registered pets
                </Link>
              </li>
              <li>
                <Link
                  href="/owners"
                  className="text-primary flex min-h-11 items-center hover:underline"
                >
                  Browse owners and households
                </Link>
              </li>
              {can(viewer, "view_aggregate_map") ? (
                <li>
                  <Link
                    href="/map"
                    className="text-primary flex min-h-11 items-center hover:underline"
                  >
                    Open the household map
                  </Link>
                </li>
              ) : null}
              {can(viewer, "export_reports") ? (
                <li>
                  <Link
                    href="/reports"
                    className="text-primary flex min-h-11 items-center hover:underline"
                  >
                    Export a CSV report
                  </Link>
                </li>
              ) : null}
            </ul>

            {isField ? (
              <p className="border-border-base text-text-muted mt-3 border-t pt-3 text-xs">
                As Field Personnel you can scan tags, view registration and vaccination status, and
                capture new registration drafts. Exact household contact details become visible only
                after a successful scan of that household&rsquo;s pet.
              </p>
            ) : null}
          </Card>
        </section>

        <section aria-labelledby="recent-scans">
          <h2 id="recent-scans" className="mb-2 text-sm font-semibold">
            Recent scans
          </h2>
          <Card>
            <ul className="divide-border-base divide-y text-sm">
              {scans.map((scan) => (
                <li key={scan.id} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
                  <Badge tone={SCAN_RESULT_TONE[scan.result]}>
                    {SCAN_RESULT_LABEL[scan.result]}
                  </Badge>
                  <time
                    dateTime={scan.occurredAt}
                    className="text-text-subtle ml-auto text-xs tabular-nums"
                  >
                    {new Date(scan.occurredAt).toISOString().slice(0, 16).replace("T", " ")}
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
