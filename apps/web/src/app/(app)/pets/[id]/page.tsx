import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ButtonLink,
  Card,
  Field,
  PageHeader,
  RegistrationBadge,
  TagBadge,
  VaccinationBadge,
} from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import {
  getOwner,
  getPet,
  listTagsForPet,
  listVaccinationHistoryForPet,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { can } from "@identipet/domain";
import { formatAge, vaccinationStanding } from "@identipet/domain";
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
        actions={
          pet.registrationStatus !== "verified" || can(viewer, "edit_verified_records") ? (
            <ButtonLink href={`/pets/${pet.id}/edit`} variant="secondary">
              Edit
            </ButtonLink>
          ) : null
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        <RegistrationBadge status={pet.registrationStatus} />
        <VaccinationBadge standing={standing} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="identity">
          <h2 id="identity" className="mb-2 text-sm font-semibold">
            Identification
          </h2>
          <Card>
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Species">{SPECIES_LABEL[pet.species]}</Field>
              <Field label="Breed">{pet.breed ?? "—"}</Field>
              <Field label="Sex">{SEX_LABEL[pet.sex]}</Field>
              <Field label="Colour">{pet.color ?? "—"}</Field>
              <Field label="Age">{formatAge(pet.birthDate)}</Field>
              <Field label="Birth date">{pet.birthDate ?? "Unknown"}</Field>
            </dl>

            <div className="border-border-base mt-4 border-t pt-3">
              <Field label="Distinguishing marks">
                {pet.distinguishingMarks ?? "None recorded"}
              </Field>
            </div>
          </Card>
        </section>

        <section aria-labelledby="tags">
          <h2 id="tags" className="mb-2 text-sm font-semibold">
            Collar tag history
          </h2>
          <Card>
            {tags.length === 0 ? (
              <p className="text-text-muted text-sm">
                No tag has been issued for this pet.
                {mayManageTags ? " You can issue one from the tag screen." : ""}
              </p>
            ) : (
              <ul className="divide-border-base divide-y text-sm">
                {tags.map((tag) => (
                  <li key={tag.id} className="py-2 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <TagBadge status={tag.status} />
                      <time
                        dateTime={tag.issuedAt}
                        className="text-text-subtle text-xs tabular-nums"
                      >
                        Issued {tag.issuedAt.slice(0, 10)}
                      </time>
                      {tag.replacedTagId ? (
                        <span className="text-text-subtle text-xs">· replacement</span>
                      ) : null}
                    </div>
                    {tag.revokedReason ? (
                      <p className="text-text-muted mt-0.5 text-xs">{tag.revokedReason}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            <p className="border-border-base text-text-subtle mt-3 border-t pt-3 text-xs">
              Tag tokens are opaque and stored only as a hash. No owner, contact, address or medical
              information is ever written to a tag.
            </p>
          </Card>
        </section>
      </div>

      <VaccinationSection
        petId={pet.id}
        petName={pet.name}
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
    </>
  );
}
