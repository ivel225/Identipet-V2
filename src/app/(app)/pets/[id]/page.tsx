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
import { getOwner, getPet, listTagsForPet, listVaccinationsForPet } from "@/lib/data/repository";
import { can } from "@/lib/domain/capabilities";
import { formatAge, vaccinationStanding } from "@/lib/domain/derive";
import { getViewer } from "@/lib/session/viewer";

const SPECIES_LABEL = { dog: "Dog", cat: "Cat", other: "Other" } as const;
const SEX_LABEL = { male: "Male", female: "Female", unknown: "Unknown" } as const;

export default async function PetDetailPage({ params }: PageProps<"/pets/[id]">) {
  const { id } = await params;

  const [viewer, pet] = await Promise.all([getViewer(), getPet(id)]);
  if (!pet) notFound();
  if (!viewer) return null;

  const [owner, tags, vaccinations] = await Promise.all([
    getOwner(pet.ownerId),
    listTagsForPet(pet.id),
    listVaccinationsForPet(pet.id),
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

      <section aria-labelledby="vaccinations" className="mt-6">
        <div className="mb-2 flex items-center justify-between">
          <h2 id="vaccinations" className="text-sm font-semibold">
            Vaccination history
          </h2>
          {!mayManageVaccinations ? (
            <span className="text-text-subtle text-xs">View only</span>
          ) : null}
        </div>

        {vaccinations.length === 0 ? (
          <EmptyState
            title="No vaccination records"
            description="Nothing has been recorded for this animal yet."
          />
        ) : (
          <Card className="overflow-x-auto p-0">
            <table className="w-full min-w-[40rem] text-sm">
              <caption className="sr-only">
                Vaccination records for {pet.name}, most recent first
              </caption>
              <thead>
                <tr className="border-border-base text-text-subtle border-b text-left text-xs uppercase">
                  <th scope="col" className="px-4 py-2 font-medium">
                    Vaccine
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Administered
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Next due
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    Batch / lot
                  </th>
                  <th scope="col" className="px-4 py-2 font-medium">
                    By
                  </th>
                </tr>
              </thead>
              <tbody className="divide-border-base divide-y">
                {vaccinations.map((v) => (
                  <tr key={v.id}>
                    <td className="px-4 py-2 font-medium">{v.vaccineName}</td>
                    <td className="px-4 py-2 tabular-nums">{v.dateAdministered}</td>
                    <td className="px-4 py-2 tabular-nums">{v.nextDueDate ?? "—"}</td>
                    <td className="px-4 py-2">{v.batchLot ?? "—"}</td>
                    <td className="px-4 py-2">{v.administeredBy ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </section>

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
