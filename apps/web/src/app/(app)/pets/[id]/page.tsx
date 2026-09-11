import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ButtonLink,
  Card,
  Field,
  PageHeader,
  SectionLabel,
  RegistrationBadge,
  VaccinationBadge,
} from "@/components/ui/primitives";
import {
  getOwner,
  getPet,
  listTagsForPet,
  listVaccinationHistoryForPet,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { can } from "@identipet/domain";
import { formatAge, vaccinationStanding } from "@identipet/domain";
import { ArchivePanel } from "@/components/archive/archive-panel";
import { TagSection } from "@/components/tags/tag-section";
import { PetPhoto } from "@/components/pets/pet-photo";
import { VaccinationSection } from "@/components/vaccinations/vaccination-section";
import { getViewer } from "@/lib/session/viewer";

const SPECIES_LABEL = { dog: "Dog", cat: "Cat", other: "Other" } as const;
const SEX_LABEL = { male: "Male", female: "Female", unknown: "Unknown" } as const;

export default async function PetDetailPage({ params }: PageProps<"/pets/[id]">) {
  const { id } = await params;

  const [viewer, pet] = await Promise.all([getViewer(), getPet(id)]);
  if (!pet) notFound();
  if (!viewer) return null;

  const [owner, tags, vaccinations, vaccinationHistory] = await Promise.all([
    getOwner(pet.ownerId),
    listTagsForPet(pet.id),
    listVaccinationsForPet(pet.id),
    listVaccinationHistoryForPet(pet.id),
  ]);

  const standing = vaccinationStanding(vaccinations);
  const mayManageVaccinations = can(viewer, "manage_vaccinations");
  const mayManageTags = can(viewer, "manage_tags");

  return (
    <>
      <PageHeader
        title={pet.name}
        description={owner ? `Owned by ${owner.fullName}` : "Owner record unavailable"}
        updatedAt={pet.updatedAt}
        actions={
          <>
            {/*
              An animal has no address of its own — it lives where its
              household does, which is why this points at the OWNER. A pet
              record is usually what somebody opens first when a stray is
              brought in, so the shortest route from "whose dog is this" to
              "where do I return it" runs through here.

              Same two conditions as on the owner record, for the same
              reasons: there has to be a point, and the reader has to hold the
              capability the map page requires.
            */}
            {owner && owner.hasHouseholdLocation && can(viewer, "view_exact_location") ? (
              <ButtonLink href={`/map?owner=${owner.id}`} variant="secondary">
                Show on the map
              </ButtonLink>
            ) : null}
            {pet.registrationStatus !== "verified" || can(viewer, "edit_verified_records") ? (
              <ButtonLink href={`/pets/${pet.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            ) : null}
          </>
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <RegistrationBadge status={pet.registrationStatus} />
        <VaccinationBadge standing={standing} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="identity">
          <SectionLabel id="identity">Identification</SectionLabel>
          <Card>
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Species">{SPECIES_LABEL[pet.species]}</Field>
              <Field label="Breed">{pet.breed ?? "—"}</Field>
              <Field label="Sex">{SEX_LABEL[pet.sex]}</Field>
              <Field label="Colour">{pet.color ?? "—"}</Field>
              <Field label="Age">{formatAge(pet.birthDate)}</Field>
              <Field label="Birth date">{pet.birthDate ?? "Unknown"}</Field>
            </dl>

            {/* Its own <dl>: Field emits <dt>/<dd>, which must be inside one. */}
            <dl className="border-border-base mt-4 border-t pt-3">
              <Field label="Distinguishing marks">
                {pet.distinguishingMarks ?? "None recorded"}
              </Field>
            </dl>
          </Card>

          <PetPhoto
            petId={pet.id}
            photoId={pet.photoPath}
            petName={pet.name}
            canEdit={can(viewer, "edit_verified_records")}
          />
        </section>

        <TagSection petId={pet.id} tags={tags} canManage={mayManageTags} />
      </div>

      <VaccinationSection
        petId={pet.id}
        petName={pet.name}
        species={pet.species}
        records={vaccinationHistory}
        canManage={mayManageVaccinations}
      />

      {owner ? (
        <p className="mt-6 text-sm">
          <Link href={`/owners/${owner.id}`} className="text-primary hover:underline">
            View owner and household record →
          </Link>
        </p>
      ) : null}

      <ArchivePanel
        kind="pet"
        id={pet.id}
        name={pet.name}
        archivedAt={pet.archivedAt}
        archiveReason={pet.archiveReason}
        canArchive={can(viewer, "edit_verified_records")}
      />
    </>
  );
}
