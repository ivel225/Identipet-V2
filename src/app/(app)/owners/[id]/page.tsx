import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ButtonLink,
  Card,
  Field,
  PageHeader,
  RegistrationBadge,
  VaccinationBadge,
} from "@/components/ui/primitives";
import { EmptyState } from "@/components/ui/states";
import {
  findPossibleDuplicateOwners,
  getOwner,
  listPetsForOwner,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { can } from "@/lib/domain/capabilities";
import { formatAge, vaccinationStanding } from "@/lib/domain/derive";
import { getViewer } from "@/lib/session/viewer";

export default async function OwnerDetailPage({ params }: PageProps<"/owners/[id]">) {
  const { id } = await params;

  const [viewer, owner] = await Promise.all([getViewer(), getOwner(id)]);
  if (!owner) notFound();
  if (!viewer) return null;

  const [pets, duplicates] = await Promise.all([
    listPetsForOwner(owner.id),
    findPossibleDuplicateOwners(owner.firstName, owner.lastName, owner.id),
  ]);

  const petsWithStanding = await Promise.all(
    pets.map(async (pet) => ({
      pet,
      standing: vaccinationStanding(await listVaccinationsForPet(pet.id)),
    })),
  );

  const maySeeExactLocation = can(viewer, "view_exact_location");

  // Verified records need the amend capability; drafts and pending do not.
  const canAmend = owner.registrationStatus !== "verified" || can(viewer, "edit_verified_records");

  return (
    <>
      <PageHeader
        title={owner.fullName}
        description="Owner and household record"
        actions={
          <>
            {canAmend ? (
              <ButtonLink href={`/owners/${owner.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            ) : null}
            <ButtonLink href={`/pets/new?ownerId=${owner.id}`}>Add pet</ButtonLink>
          </>
        }
      />

      {duplicates.length > 0 ? (
        <div
          role="status"
          className="border-warning/40 bg-warning-soft text-warning mb-4 rounded-xl border p-3 text-sm"
        >
          <p className="font-medium">Possible duplicate record</p>
          <p className="mt-0.5">
            {duplicates.length} other {duplicates.length === 1 ? "owner shares" : "owners share"}{" "}
            this name:{" "}
            {duplicates.map((d, i) => (
              <span key={d.id}>
                {i > 0 ? ", " : ""}
                <Link href={`/owners/${d.id}`} className="underline">
                  {d.fullName}
                </Link>
              </span>
            ))}
            . Confirm these are different households before adding new records.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="contact">
          <h2 id="contact" className="mb-2 text-sm font-semibold">
            Contact
          </h2>
          <Card>
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Status">
                <RegistrationBadge status={owner.registrationStatus} />
              </Field>
              <Field label="Contact number">{owner.contactNumber ?? "—"}</Field>
              <Field label="Email">{owner.email ?? "—"}</Field>
              <Field label="Barangay">{owner.barangayName ?? "—"}</Field>
              <Field label="Address">{owner.addressLine ?? "—"}</Field>
            </dl>
          </Card>
        </section>

        <section aria-labelledby="household">
          <h2 id="household" className="mb-2 text-sm font-semibold">
            Registered household location
          </h2>
          <Card>
            {!owner.hasHouseholdLocation ? (
              <p className="text-text-muted text-sm">
                No household location has been captured for this owner yet.
              </p>
            ) : maySeeExactLocation ? (
              <>
                <dl className="grid grid-cols-2 gap-4">
                  <Field label="Source">{owner.locationSource ?? "—"}</Field>
                  <Field label="Verified">
                    {owner.locationVerifiedAt
                      ? new Date(owner.locationVerifiedAt).toISOString().slice(0, 10)
                      : "Not verified"}
                  </Field>
                </dl>
                <p className="border-border-base text-text-muted mt-3 border-t pt-3 text-xs">
                  Precise coordinates load separately through an entitlement-checked request and are
                  not part of this page&rsquo;s data. Map view arrives in Chunk 17.
                </p>
              </>
            ) : (
              <div className="text-sm">
                <p className="text-warning font-medium">Exact location hidden</p>
                <p className="text-text-muted mt-1">
                  A household location is on file, but your role cannot view precise coordinates.
                  Field Personnel gain temporary access after a successful scan of this
                  household&rsquo;s pet.
                </p>
              </div>
            )}
          </Card>
        </section>
      </div>

      <section aria-labelledby="pets" className="mt-6">
        <h2 id="pets" className="mb-2 text-sm font-semibold">
          Pets in this household
        </h2>

        {petsWithStanding.length === 0 ? (
          <EmptyState
            title="No pets recorded"
            description="This household has no registered animals yet."
          />
        ) : (
          <ul className="space-y-2">
            {petsWithStanding.map(({ pet, standing }) => (
              <li key={pet.id}>
                <Link href={`/pets/${pet.id}`} className="block rounded-xl">
                  <Card className="hover:border-border-strong transition-colors">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium">{pet.name}</span>
                      <RegistrationBadge status={pet.registrationStatus} />
                      <VaccinationBadge standing={standing} />
                    </div>
                    <p className="text-text-muted mt-1 text-sm">
                      {[
                        pet.species === "other" ? "Other" : pet.species,
                        pet.breed,
                        formatAge(pet.birthDate),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
