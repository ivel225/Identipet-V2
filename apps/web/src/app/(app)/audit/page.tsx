import { Suspense } from "react";
import { Badge, ButtonLink, Card, PageHeader, SectionLabel } from "@/components/ui/primitives";
import { canReadMobileSyncLogs } from "@/lib/reports/mobile-sync-logs";
import { EmptyState, ListSkeleton, PermissionDeniedState } from "@/components/ui/states";
import { listRecentScans } from "@/lib/data/repository";
import { listAuditEvents } from "@/lib/audit/record";
import { requireCapability } from "@/lib/session/guard";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";
import {
  AUDIT_ACTION_LABELS,
  NOTABLE_AUDIT_ACTIONS,
  ROLE_LABELS,
  SCAN_RESULT_LABELS,
  SCAN_RESULT_TONES,
} from "@identipet/domain";

export const metadata = { title: "Scan & audit log" };

const RESULT_TONE = SCAN_RESULT_TONES;
const RESULT_LABEL = SCAN_RESULT_LABELS;
const ACTION_LABEL = AUDIT_ACTION_LABELS;
const NOTABLE = NOTABLE_AUDIT_ACTIONS;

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
async function AuditTrail({ page, pageSize }: { page?: number; pageSize?: number }) {
  const events = pageArray(await listAuditEvents({}, 100), { page, pageSize });

  if (events.total === 0) {
    return (
      <EmptyState
        title="No changes recorded yet"
        description="Registrations, corrections, tag changes and exports appear here as they happen."
      />
    );
  }

  return (
    <>
      <ul className="space-y-2">
        {events.rows.map((event) => (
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
      <Pagination
        page={events}
        base="/audit"
        params={{ scanPage: undefined, pageSize: pageSize ? String(pageSize) : undefined }}
        pageParamName="auditPage"
        noun={{ one: "recent audit event", many: "recent audit events" }}
      />
    </>
  );
}

/** The scan history table, streamed for the same reason. */
async function ScanHistory({ page, pageSize }: { page?: number; pageSize?: number }) {
  const scans = pageArray(await listRecentScans(50), { page, pageSize });

  return (
    <>
      {/*
      tabIndex + role/label: the table is wider than a phone viewport, so this
      container scrolls. Without a tab stop a keyboard-only user cannot reach
      the off-screen columns at all — axe reports it as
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
            {scans.rows.map((scan) => (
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
      <Pagination
        page={scans}
        base="/audit"
        params={{ auditPage: undefined, pageSize: pageSize ? String(pageSize) : undefined }}
        pageParamName="scanPage"
        noun={{ one: "recent scan", many: "recent scans" }}
      />
    </>
  );
}

export default async function AuditPage({ searchParams }: PageProps<"/audit">) {
  /*
    The capability check stays in the page body and blocks, deliberately. You
    cannot stream a refusal: the shell would go out saying "Scan & audit log"
    with a skeleton under it, and only then be replaced by "you may not view
    this". Deciding whether the page exists for this viewer has to happen
    before anything is sent.
  */
  const { allowed, viewer } = await requireCapability("view_audit_log");
  if (!allowed) return <PermissionDeniedState what="the audit log" />;

  const params = await searchParams;
  const auditPage = pageParam(params.auditPage);
  const scanPage = pageParam(params.scanPage);
  const pageSize = pageSizeParam(params.pageSize);

  return (
    <>
      <PageHeader
        title="Scan & audit log"
        description="Who changed what, and every tag resolution — including the ones that failed."
        actions={
          canReadMobileSyncLogs(viewer) ? (
            <ButtonLink href="/audit/sync-logs" variant="secondary">
              Mobile sync logs
            </ButtonLink>
          ) : undefined
        }
      />

      <section aria-labelledby="audit-trail" className="mb-8">
        <SectionLabel id="audit-trail">Audit trail</SectionLabel>

        <Suspense fallback={<ListSkeleton rows={4} />}>
          <AuditTrail page={auditPage} pageSize={pageSize} />
        </Suspense>
      </section>

      <section aria-labelledby="scan-history">
        <SectionLabel id="scan-history">Scan history</SectionLabel>

        <Suspense fallback={<ListSkeleton rows={5} />}>
          <ScanHistory page={scanPage} pageSize={pageSize} />
        </Suspense>
      </section>
    </>
  );
}
