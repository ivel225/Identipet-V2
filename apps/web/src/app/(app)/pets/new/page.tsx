import { PetForm } from "@/components/forms/pet-form";
import { Card, PageHeader } from "@/components/ui/primitives";
import { EmptyState, PermissionDeniedState } from "@/components/ui/states";
import { ButtonLink } from "@/components/ui/primitives";
import { getOwner, listOwnersPage, listUnassignedTags } from "@/lib/data/repository";
import { can, SUGGESTION_LIMIT } from "@identipet/domain";
import { getViewer } from "@/lib/session/viewer";

export const metadata = { title: "New pet" };

export default async function NewPetPage({ searchParams }: PageProps<"/pets/new">) {
  const viewer = await getViewer();
  if (!viewer || !can(viewer, "register_records"))
    return <PermissionDeniedState what="pet registration" />;

  const params = await searchParams;
  const ownerId = typeof params.ownerId === "string" ? params.ownerId : undefined;

  const [ownersPage, selectedOwner] = await Promise.all([
    listOwnersPage({}, { page: 1, pageSize: SUGGESTION_LIMIT, order: "recent" }),
    ownerId ? getOwner(ownerId) : Promise.resolve(null),
  ]);
  const owners = [...ownersPage.rows];
  if (
    selectedOwner &&
    !selectedOwner.archivedAt &&
    !owners.some((owner) => owner.id === selectedOwner.id)
  ) {
    owners.push(selectedOwner);
  }

  // A pet cannot exist without an owner, so say so plainly rather than
  // presenting a form with an empty required dropdown.
  if (ownersPage.total === 0) {
    return (
      <>
        <PageHeader parent={{ href: "/pets", label: "Pets" }} title="Register a pet" />
        <EmptyState
          title="Register an owner first"
          description="Every pet belongs to a household, so there must be an owner record before a pet can be added."
          action={<ButtonLink href="/owners/new">Register an owner</ButtonLink>}
        />
      </>
    );
  }

  /*
    Tags from storage that could go on this animal's collar right now: only
    ones read back (so the chip is known to carry the code), and only offered
    to somebody who manages tags. The action re-checks both.
  */
  const stockTagLabels = can(viewer, "manage_tags")
    ? (await listUnassignedTags())
        .filter((tag) => tag.status === "active" && tag.label)
        .map((tag) => tag.label!)
    : [];

  return (
    <>
      <PageHeader
        parent={{ href: "/pets", label: "Pets" }}
        title="Register a pet"
        description="Saved straight to the register as a verified record."
      />
      <Card>
        <PetForm owners={owners} defaultOwnerId={ownerId} stockTagLabels={stockTagLabels} />
      </Card>
    </>
  );
}
