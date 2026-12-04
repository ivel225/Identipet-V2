import { notFound } from "next/navigation";
import { PetForm } from "@/components/forms/pet-form";
import { Card, PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { getOwner, getPet, listOwnersPage } from "@/lib/data/repository";
import { can, SUGGESTION_LIMIT } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "Edit pet" };

export default async function EditPetPage({ params }: PageProps<"/pets/[id]/edit">) {
  const { id } = await params;

  const [viewer, pet] = await Promise.all([getViewer(), getPet(id)]);
  if (!pet) notFound();
  if (!viewer || !viewer.active) return <PermissionDeniedState what="this record" />;

  if (!can(viewer, "edit_verified_records")) {
    return <PermissionDeniedState what="verified pet records" />;
  }

  const [ownersPage, selectedOwner] = await Promise.all([
    listOwnersPage({}, { page: 1, pageSize: SUGGESTION_LIMIT, order: "recent" }),
    getOwner(pet.ownerId),
  ]);
  const owners = [...ownersPage.rows];
  if (
    selectedOwner &&
    !selectedOwner.archivedAt &&
    !owners.some((owner) => owner.id === selectedOwner.id)
  ) {
    owners.push(selectedOwner);
  }

  return (
    <>
      <PageHeader
        parent={{ href: `/pets/${pet.id}`, label: pet.name }}
        title={`Edit ${pet.name}`}
        description={`Version ${pet.version}. Changes are rejected if someone else saves first.`}
      />
      <Card>
        <PetForm pet={pet} owners={owners} />
      </Card>
    </>
  );
}
