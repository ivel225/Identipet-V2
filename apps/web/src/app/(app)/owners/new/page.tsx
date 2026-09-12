import { OwnerForm } from "@/components/forms/owner-form";
import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { listBarangays } from "@/lib/data/repository";
import { can } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "New owner" };

export default async function NewOwnerPage() {
  const viewer = await getViewer();
  if (!viewer || !viewer.active) return <PermissionDeniedState what="owner registration" />;

  const barangays = await listBarangays();
  const submitsAsDraft = !can(viewer, "edit_verified_records");

  return (
    <>
      <PageHeader
        parent={{ href: "/owners", label: "Owners" }}
        title="Register an owner"
        description={
          submitsAsDraft
            ? "This will be saved as a draft for veterinary staff to review."
            : "This will be saved as pending, awaiting verification."
        }
      />
      <Card>
        <OwnerForm barangays={barangays} canCaptureLocation={can(viewer, "view_exact_location")} />
      </Card>
    </>
  );
}
