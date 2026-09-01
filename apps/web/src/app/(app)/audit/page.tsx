import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { EmptyState, PermissionDeniedState } from "@/components/ui/states";
import { listRecentScans } from "@/lib/data/repository";
import { listAuditEvents } from "@/lib/audit/record";
import { requireCapability } from "@/lib/session/guard";
import { ROLE_LABELS } from "@identipet/domain";
import type { AuditAction, ScanResult } from "@identipet/domain";

export const metadata = { title: "Scan & Audit Log" };

const RESULT_TONE = {
  known: "success",
  unknown: "warning",
  inactive: "warning",
  unauthorized: "danger",
  malformed: "danger",
  rate_limited: "danger",
} as const;

const RESULT_LABEL: Record<ScanResult, string> = {
  known: "Resolved",
  unknown: "Unknown tag",
  inactive: "Inactive tag",
  unauthorized: "Not permitted",
  malformed: "Unreadable",
  rate_limited: "Rate limited",
};

const ACTION_LABEL: Record<AuditAction, string> = {
  "owner.created": "Owner registered",
  "owner.updated": "Owner amended",
  "pet.created": "Pet registered",
  "pet.updated": "Pet amended",
  "vaccination.created": "Vaccination recorded",
  "vaccination.corrected": "Vaccination corrected",
  "tag.issued": "Tag issued",
  "tag.verified": "Tag verified",
  "tag.replaced": "Tag replaced",
  "tag.deactivated": "Tag deactivated",
  "location.captured": "Location captured",
  "location.updated": "Location changed",
  "report.exported": "Report exported",
  "user.role_changed": "Role changed",
  "user.activated": "Account activated",
  "user.deactivated": "Account deactivated",
  "capability.granted": "Permission granted",
  "capability.revoked": "Permission revoked",
  "owner.archived": "Owner archived",
  "owner.restored": "Owner restored",
  "pet.archived": "Pet archived",
  "pet.restored": "Pet restored",
};

/** Corrections, revocations and exports are the entries an auditor looks for. */
const NOTABLE: ReadonlySet<AuditAction> = new Set<AuditAction>([
  "vaccination.corrected",
  "tag.replaced",
  "tag.deactivated",
  "location.updated",
  "report.exported",
  // Anything that changes who can do what is what an auditor looks for first.
  "user.role_changed",
  "user.deactivated",
  "capability.granted",
  "capability.revoked",
  "owner.archived",
  "pet.archived",
]);

function when(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}

export default async function AuditPage() {
  const { allowed } = await requireCapability("view_audit_log");
  if (!allowed) return <PermissionDeniedState what="the audit log" />;

  const [scans, events] = await Promise.all([
    listRecentScans(50),
    Promise.resolve(listAuditEvents({}, 100)),
  ]);

  return (
    <>
      <PageHeader
        title="Scan & audit log"
        description="Who changed what, and every tag resolution — including the ones that failed."
      />

      <section aria-labelledby="audit-trail" className="mb-8">
        <h2 id="audit-trail" className="mb-2 text-sm font-semibold">
          Audit trail
        </h2>

        {events.length === 0 ? (
          <EmptyState
            title="No changes recorded yet"
            description="Registrations, corrections, tag changes and exports appear here as they happen."
          />
        ) : (
          <ul className="space-y-2">
            {events.map((event) => (
              <li key={event.id} data-testid="audit-entry">
                <Card>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <Badge tone={NOTABLE.has(event.action) ? "warning" : "neutral"}>
                      {ACTION_LABEL[event.action]}
                    </Badge>
                    <span className="text-sm">
                      {event.actorName ?? "Unknown"}
                      {event.actorRole ? (
                        <span className="text-text-subtle"> · {ROLE_LABELS[event.actorRole]}</span>
                      ) : null}
                    </span>
                    <time
                      dateTime={event.occurredAt}
                      className="text-text-subtle ml-auto text-xs tabular-nums"
                    >
                      {when(event.occurredAt)}
                    </time>
                  </div>

                  {event.reason ? (
                    <p className="mt-1.5 text-sm">
                      <span className="text-text-subtle">Reason: </span>
                      {event.reason}
                    </p>
                  ) : null}

                  {event.changes.length > 0 ? (
                    <ul className="text-text-muted mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-xs">
                      {event.changes.map((change) => (
                        <li key={change.field}>
                          <span className="font-medium">{change.field}</span>
                          {change.before ? ` ${change.before} →` : ":"} {change.after ?? "cleared"}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </Card>
              </li>
            ))}
          </ul>
        )}

        <p className="text-text-subtle mt-2 text-xs">
          Values of sensitive fields — coordinates, contact details, free-text notes — are
          deliberately not recorded here. Viewing this log is a lower bar than viewing an exact
          household location, so logging the values would route around that gate. The record itself
          remains the source of truth.
        </p>
      </section>

      <section aria-labelledby="scan-history">
        <h2 id="scan-history" className="mb-2 text-sm font-semibold">
          Scan history
        </h2>

        {/*
          tabIndex + role/label: the table is wider than a phone viewport, so
          this container scrolls. Without a tab stop a keyboard-only user
          cannot reach the off-screen columns at all — axe reports it as
          `scrollable-region-focusable`, WCAG 2.1.1, serious.
        */}
        <Card
          className="overflow-x-auto p-0"
          tabIndex={0}
          role="region"
          aria-label="Scan history, scrollable"
        >
          <table className="w-full min-w-[36rem] text-sm">
            <caption className="sr-only">Recent scan events, most recent first</caption>
            <thead>
              <tr className="border-border-base text-text-subtle border-b text-left text-xs uppercase">
                <th scope="col" className="px-4 py-2 font-medium">
                  When
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Result
                </th>
                <th scope="col" className="px-4 py-2 font-medium">
                  Source
                </th>
              </tr>
            </thead>
            <tbody className="divide-border-base divide-y">
              {scans.map((scan) => (
                <tr key={scan.id}>
                  <td className="px-4 py-2 tabular-nums">
                    <time dateTime={scan.occurredAt}>{when(scan.occurredAt)}</time>
                  </td>
                  <td className="px-4 py-2">
                    <Badge tone={RESULT_TONE[scan.result]}>{RESULT_LABEL[scan.result]}</Badge>
                  </td>
                  <td className="text-text-muted px-4 py-2">
                    {scan.source === "offline_queued" ? "Queued offline" : "Online"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <p className="text-text-subtle mt-2 text-xs">
          Failed resolutions are kept as well as successful ones. Repeated unknown results from one
          device is the signal that matters.
        </p>
      </section>
    </>
  );
}
