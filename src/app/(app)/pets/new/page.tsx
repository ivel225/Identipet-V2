import { PetForm } from "@/components/forms/pet-form";
import { Card, PageHeader } from "@/components/ui/primitives";
import { EmptyState, PermissionDeniedState } from "@/components/ui/states";
import { ButtonLink } from "@/components/ui/primitives";
import { listOwners } from "@/lib/data/repository";
import { can } from "@/lib/domain/capabilities";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "New pet" };

export default async function NewPetPage({ searchParams }: PageProps<"/pets/new">) {
  const viewer = await getViewer();
  if (!viewer || !viewer.active) return <PermissionDeniedState what="pet registration" />;

  const params = await searchParams;
  const ownerId = typeof params.ownerId === "string" ? params.ownerId : undefined;

  const owners = await listOwners();

  // A pet cannot exist without an owner, so say so plainly rather than
  // presenting a form with an empty required dropdown.
  if (owners.length === 0) {
    return (
      <>
        <PageHeader title="Register a pet" />
        <EmptyState
          title="Register an owner first"
          description="Every pet belongs to a household, so there must be an owner record before a pet can be added."
          action={<ButtonLink href="/owners/new">Register an owner</ButtonLink>}
        />
      </>
    );
  }

  const submitsAsDraft = !can(viewer, "edit_verified_records");

  return (
    <>
      <PageHeader
        title="Register a pet"
        description={
          submitsAsDraft
            ? "This will be saved as a draft for veterinary staff to review."
            : "This will be saved as pending, awaiting verification."
        }
      />
      <Card>
        <PetForm owners={owners} defaultOwnerId={ownerId} />
      </Card>
    </>
  );
}
