import { Badge, Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { listRecentScans } from "@/lib/data/repository";
import { requireCapability } from "@/lib/session/guard";
import type { ScanResult } from "@/lib/domain/types";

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

export default async function AuditPage() {
  const { allowed } = await requireCapability("view_audit_log");
  if (!allowed) return <PermissionDeniedState what="the audit log" />;

  const scans = await listRecentScans(50);

  return (
    <>
      <PageHeader
        title="Scan & audit log"
        description="Every tag resolution is recorded, including the ones that failed."
      />

      <Card className="overflow-x-auto p-0">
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
                  <time dateTime={scan.occurredAt}>
                    {scan.occurredAt.slice(0, 16).replace("T", " ")}
                  </time>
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

      <p className="text-text-subtle mt-3 text-xs">
        The full immutable audit trail (record corrections, tag lifecycle, coordinate changes)
        arrives in Chunk 20. The underlying table already refuses UPDATE and DELETE.
      </p>
    </>
  );
}
