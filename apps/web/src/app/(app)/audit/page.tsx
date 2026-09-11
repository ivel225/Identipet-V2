import { Suspense } from "react";
import { Badge, Card, PageHeader, SectionLabel } from "@/components/ui/primitives";
import { EmptyState, ListSkeleton, PermissionDeniedState } from "@/components/ui/states";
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
  unassigned: "neutral",
} as const;

const RESULT_LABEL: Record<ScanResult, string> = {
  known: "Resolved",
  unknown: "Unknown tag",
  inactive: "Inactive tag",
  unauthorized: "Not permitted",
  malformed: "Unreadable",
  rate_limited: "Rate limited",
  unassigned: "Unlinked stock tag",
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
  "tag.assigned": "Tag linked to a pet",
  "tag.label_changed": "Tag ID changed",
  "tag.restored": "Tag restored to storage",
  "location.captured": "Location captured",
  "location.updated": "Location changed",
  "report.exported": "Report exported",
  "user.role_changed": "Role changed",
  "user.activated": "Account activated",
  "user.deactivated": "Account deactivated",
  "user.account_created": "Account created",
  "user.password_reset": "Password reset",
  "user.password_changed": "Password changed",
  "capability.granted": "Permission granted",
  "capability.revoked": "Permission revoked",
  "owner.archived": "Owner archived",
  "owner.restored": "Owner restored",
  "pet.archived": "Pet archived",
  "pet.restored": "Pet restored",
  "device.registered": "Device registered",
  "device.revoked": "Device revoked",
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
  // Creating an account and resetting a password both hand somebody a way
  // into the register, which is precisely what an auditor came to check.
  "user.account_created",
  "user.password_reset",
  "capability.granted",
  "capability.revoked",
  "owner.archived",
  "pet.archived",
  // Cutting a device off is how a lost or shared phone stops holding the
  // register, so it is exactly what somebody reviewing an incident looks for.
  "device.revoked",
]);

function when(iso: string): string {
  return iso.slice(0, 16).replace("T", " ");
}
/**
 * The audit trail, streamed on its own boundary.
 *
 * Separate from the scan history below because the two reads are independent:
 * one boundary around both would hold whichever finished first hostage to the
 * slower one. This is also the section that grows without bound — every
 * registration, correction, tag change and export adds a row here.
 */
async function AuditTrail() {
  const events = await listAuditEvents({}, 100);

  if (events.length === 0) {
    return (
      <EmptyState
        title="No changes recorded yet"
        description="Registrations, corrections, tag changes and exports appear here as they happen."
      />
    );
  }

  return (
    <ul className="space-y-2">
      {events.map((event) => (
        <li
          key={event.id}
          data-testid="audit-entry"
          /*
            Which record the entry is about, as an attribute.

            The trail is append-only and this suite never resets the database,
            so an assertion phrased as "there is an entry saying X" matches
            whatever a previous run left behind. One of today's tests passed
            that way with its guard deliberately broken, and only the mutation
            harness said so. An entry can now be addressed by the record it
            concerns, which is unique to the run that made it.
          */
          data-entity-id={event.entityId ?? undefined}
        >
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
  );
}

/** The scan history table, streamed for the same reason. */
async function ScanHistory() {
  const scans = await listRecentScans(50);

  return (
    /*
      tabIndex + role/label: the table is wider than a phone viewport, so this
      container scrolls. Without a tab stop a keyboard-only user cannot reach
      the off-screen columns at all — axe reports it as
      `scrollable-region-focusable`, WCAG 2.1.1, serious.
    */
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
  );
}

export default async function AuditPage() {
  /*
    The capability check stays in the page body and blocks, deliberately. You
    cannot stream a refusal: the shell would go out saying "Scan & audit log"
    with a skeleton under it, and only then be replaced by "you may not view
    this". Deciding whether the page exists for this viewer has to happen
    before anything is sent.
  */
  const { allowed } = await requireCapability("view_audit_log");
  if (!allowed) return <PermissionDeniedState what="the audit log" />;

  return (
    <>
      <PageHeader
        title="Scan & audit log"
        description="Who changed what, and every tag resolution — including the ones that failed."
      />

      <section aria-labelledby="audit-trail" className="mb-8">
        <SectionLabel id="audit-trail">Audit trail</SectionLabel>

        <Suspense fallback={<ListSkeleton rows={4} />}>
          <AuditTrail />
        </Suspense>

        <p className="text-text-subtle mt-2 text-xs">
          Values of sensitive fields — coordinates, contact details, free-text notes — are
          deliberately not recorded here. Viewing this log is a lower bar than viewing an exact
          household location, so logging the values would route around that gate. The record itself
          remains the source of truth.
        </p>
      </section>

      <section aria-labelledby="scan-history">
        <SectionLabel id="scan-history">Scan history</SectionLabel>

        <Suspense fallback={<ListSkeleton rows={5} />}>
          <ScanHistory />
        </Suspense>

        <p className="text-text-subtle mt-2 text-xs">
          Failed resolutions are kept as well as successful ones. Repeated unknown results from one
          device is the signal that matters.
        </p>
      </section>
    </>
  );
}
