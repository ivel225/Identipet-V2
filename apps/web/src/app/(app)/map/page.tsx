import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { requireCapability } from "@/lib/session/guard";

export const metadata = { title: "Household Map" };

export default async function MapPage() {
  const { allowed } = await requireCapability("view_aggregate_map");
  if (!allowed) return <PermissionDeniedState what="the household map" />;

  return (
    <>
      <PageHeader
        title="Household map"
        description="Registered household locations across the pilot area."
      />
      <Card>
        <p className="text-text-muted text-sm">
          The clustered MapLibre view is built in Chunk 17, once the PostGIS-backed bounds query is
          running against the local database.
        </p>
        <p className="text-text-muted mt-2 text-sm">
          Two rules already fixed by the schema: the point plotted is the owner&rsquo;s{" "}
          <strong className="text-text">registered household</strong>, never a pet&rsquo;s live
          position, and map tiles are never cached for offline use.
        </p>
      </Card>
    </>
  );
}
