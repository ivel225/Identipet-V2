import { notFound } from "next/navigation";
import { OwnerForm } from "@/components/forms/owner-form";
import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { getOwner, listBarangays } from "@/lib/data/repository";
import { can } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "Edit owner" };

export default async function EditOwnerPage({ params }: PageProps<"/owners/[id]/edit">) {
  const { id } = await params;

  const [viewer, owner] = await Promise.all([getViewer(), getOwner(id)]);
  if (!owner) notFound();
  if (!viewer || !viewer.active) return <PermissionDeniedState what="this record" />;

  // Same rule the Server Action enforces. Checked here too so the user gets a
  // clear refusal instead of filling in a form that will be rejected on submit.
  if (owner.registrationStatus === "verified" && !can(viewer, "edit_verified_records")) {
    return <PermissionDeniedState what="verified owner records" />;
  }

  const barangays = await listBarangays();

  return (
    <>
      {/*
        Up to the record being edited, not to the list: that is where Cancel
        goes and where the edit was opened from.
      */}
      <PageHeader
        parent={{ href: `/owners/${owner.id}`, label: owner.fullName }}
        title={`Edit ${owner.fullName}`}
        description={`Version ${owner.version}. Changes are rejected if someone else saves first.`}
      />
      <Card>
        <OwnerForm owner={owner} barangays={barangays} />
      </Card>
    </>
  );
}
