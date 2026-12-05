import { PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { ScanPerformanceOverview } from "@/components/perf/performance-results";
import {
  MobileSyncLogsSection,
  syncLogAddressParams,
} from "@/components/reports/mobile-sync-logs-section";
import { listPerformanceAttempts } from "@/lib/data/repository";
import { canReadMobileSyncLogs } from "@/lib/reports/mobile-sync-logs";
import { requireCapability } from "@/lib/session/guard";
import { parsePerformanceFilters, performanceSince, summariseOverview } from "@identipet/domain";

export const metadata = { title: "System performance" };

const BASE = "/reports/system-performance";

/**
 * Reached only from the button at the foot of Reports: scan performance for
 * everyone who can export reports, and the phones' sync logs for audit readers.
 */
export default async function SystemPerformancePage({
  searchParams,
}: PageProps<"/reports/system-performance">) {
  const { allowed, viewer } = await requireCapability("export_reports");
  if (!allowed) return <PermissionDeniedState what="system performance" />;

  const params = await searchParams;
  const showSyncLogs = canReadMobileSyncLogs(viewer);

  // Each section's filters live in the address and are carried through the other's form.
  const perfQuery = new URLSearchParams();
  for (const key of ["days", "platform", "operation", "label"] as const) {
    const value = params[key];
    if (typeof value === "string" && value !== "") perfQuery.set(key, value);
  }
  const perfKeep = Object.fromEntries(perfQuery.entries());
  const syncKeep = showSyncLogs ? syncLogAddressParams(params) : {};

  const perfFilters = parsePerformanceFilters(perfQuery);
  const performanceAttempts = await listPerformanceAttempts({
    since: performanceSince(perfFilters.days),
    platform: perfFilters.platform,
    operation: perfFilters.operation,
  });
  // Every label in the period, for the label filter; the label itself is applied below.
  const perfLabels = [
    ...new Set(performanceAttempts.map((a) => a.testId).filter((l): l is string => l !== null)),
  ].sort();
  const overview = summariseOverview(
    perfFilters.label
      ? performanceAttempts.filter((a) => a.testId === perfFilters.label)
      : performanceAttempts,
  );

  return (
    <>
      <PageHeader
        parent={{ href: "/reports", label: "Back to reports" }}
        title="System performance"
        description="How quickly scans, records and the phones' sync respond, with Excel, PDF and CSV downloads."
      />

      <ScanPerformanceOverview
        key={JSON.stringify(perfFilters)}
        overview={overview}
        filters={perfFilters}
        labels={perfLabels}
        keep={syncKeep}
      />

      {showSyncLogs ? <MobileSyncLogsSection params={params} base={BASE} keep={perfKeep} /> : null}
    </>
  );
}
