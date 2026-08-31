import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { requireCapability } from "@/lib/session/guard";

export const metadata = { title: "Reports" };

export default async function ReportsPage() {
  const { allowed } = await requireCapability("export_reports");
  if (!allowed) return <PermissionDeniedState what="reports" />;

  return (
    <>
      <PageHeader title="Reports" description="CSV extracts for the pilot review." />
      <Card>
        <p className="text-text-muted text-sm">
          CSV export is built in Chunk 20. Exports will exclude precise household coordinates unless
          the requester holds the exact-location capability, and every export is recorded as an
          audit event.
        </p>
      </Card>
    </>
  );
}
