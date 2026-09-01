import { PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { HouseholdMap } from "@/components/map/household-map";
import { listBarangays } from "@/lib/data/repository";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";

export const metadata = { title: "Household Map" };

export default async function MapPage() {
  const { allowed } = await requireCapability("view_aggregate_map");
  if (!allowed) return <PermissionDeniedState what="the household map" />;

  // Seeing the map feature and seeing precise points are separate
  // entitlements. The data endpoint checks both; so does this page, so
  // somebody in that position gets a clear refusal rather than an empty map.
  const viewer = await getViewer();
  if (!viewer || !can(viewer, "view_exact_location")) {
    return <PermissionDeniedState what="exact household locations" />;
  }

  const barangays = await listBarangays();

  return (
    <>
      <PageHeader
        title="Household map"
        description="Registered household locations across the pilot area."
      />
      <HouseholdMap barangays={barangays} />
    </>
  );
}
