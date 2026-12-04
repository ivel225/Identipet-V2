import { ServerTiming } from "@/lib/perf/server-timing";
import type { Metadata } from "next";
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
  listUnassignedTags,
  listVaccinationHistoryForPet,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { can } from "@identipet/domain";
import { formatAge, missingPetInfo, pilotDateOf, vaccinationStanding } from "@identipet/domain";
import { MissingInfo } from "@/components/ui/missing-info";
import { PrintButton } from "@/components/ui/print-button";
import { ArchivePanel } from "@/components/archive/archive-panel";
import { TagSection } from "@/components/tags/tag-section";
import { PetPhoto } from "@/components/pets/pet-photo";
import { PerfDisplayMarker } from "@/components/perf/perf-display-marker";
import { VaccinationSection } from "@/components/vaccinations/vaccination-section";
import { getViewer } from "@/lib/session/viewer";
import { safeReturnTo } from "@/lib/navigation/return-to";

const SPECIES_LABEL = { dog: "Dog", cat: "Cat", other: "Other" } as const;
const SEX_LABEL = { male: "Male", female: "Female", unknown: "Unknown" } as const;

/** The pet's name in the browser tab, so several open records can be told apart. */
export async function generateMetadata({ params }: PageProps<"/pets/[id]">): Promise<Metadata> {
  const { id } = await params;
  const pet = await getPet(id);
  return { title: pet ? pet.name : "Pet not found" };
}

export default async function PetDetailPage({ params, searchParams }: PageProps<"/pets/[id]">) {
  const { id } = await params;
  // Set by the scan screen when a collar read opened this record.
  const { scanned, returnTo } = await searchParams;
  // This page's share of the request that opened it, for performance timing.
  const timing = new ServerTiming();

  const [viewer, pet] = await timing.db(Promise.all([getViewer(), getPet(id)]));
  if (!pet) notFound();
  if (!viewer) return null;

  const [owner, tags, vaccinations, vaccinationHistory] = await timing.db(
    Promise.all([
      getOwner(pet.ownerId),
      listTagsForPet(pet.id),
      listVaccinationsForPet(pet.id),
      listVaccinationHistoryForPet(pet.id),
    ]),
  );

  const standing = vaccinationStanding(vaccinations);
  // An archived animal's history is read-only; the actions refuse it too.
  const mayManageVaccinations = can(viewer, "manage_vaccinations") && !pet.archivedAt;
  const mayManageTags = can(viewer, "manage_tags");

  /*
    The ready tags in storage, suggested when linking or replacing. Only
    confirmed ones — the action refuses the rest — and only fetched for
    somebody who may manage tags.
  */
  const stockTagLabels = mayManageTags
    ? (await timing.db(listUnassignedTags()))
        .filter((tag) => tag.status === "active" && tag.label)
        .map((tag) => tag.label!)
    : [];

  return (
    <>
      {/* Closes a performance-testing scan, if one is waiting for this pet. */}
      <PerfDisplayMarker petId={pet.id} serverTiming={timing.split()} />
      <PageHeader
        parent={{ href: safeReturnTo(returnTo, "/pets"), label: "Back to list" }}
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
            {owner &&
            owner.hasHouseholdLocation &&
            can(viewer, "view_aggregate_map") &&
            can(viewer, "view_exact_location") ? (
              <ButtonLink href={`/map?owner=${owner.id}`} variant="secondary">
                Show on the map
              </ButtonLink>
            ) : null}
            {can(viewer, "edit_verified_records") || can(viewer, "export_reports") ? (
              <PrintButton />
            ) : null}
            {can(viewer, "edit_verified_records") ? (
              <ButtonLink href={`/pets/${pet.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            ) : null}
          </>
        }
      />

      {/*
        Arrived here from a collar scan. Said, with the way back, because the
        next thing somebody at a doorstep or a pound does is scan another
        animal.
      */}
      {scanned === "1" ? (
        <div
          role="status"
          data-print="hide"
          className="border-success/40 bg-success-soft text-success mb-4 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border px-3.5 py-2 text-sm"
        >
          <span className="font-medium">Found by scanning its collar tag.</span>
          <Link href="/scan" className="font-medium underline-offset-2 hover:underline">
            Scan another tag
          </Link>
        </div>
      ) : null}

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <RegistrationBadge status={pet.registrationStatus} />
        <VaccinationBadge standing={standing} />
        {/* What this record still lacks, in the lists' amber "No …" labels. */}
        <MissingInfo items={missingPetInfo(pet)} />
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
            canAdd={can(viewer, "edit_verified_records") && !pet.photoPath}
          />
        </section>

        <TagSection
          key={pet.id}
          petId={pet.id}
          petName={pet.name}
          tags={tags}
          canManage={mayManageTags}
          stockTagLabels={stockTagLabels}
        />
      </div>

      <VaccinationSection
        key={pet.id}
        petId={pet.id}
        petName={pet.name}
        species={pet.species}
        records={vaccinationHistory}
        canManage={mayManageVaccinations}
      />

      {owner ? (
        <p data-print="hide" className="mt-6 text-sm">
          <Link
            href={`/owners/${owner.id}`}
            className="text-primary inline-flex min-h-11 items-center hover:underline"
          >
            View owner and household record →
          </Link>
        </p>
      ) : null}

      {/* Only on paper: where the sheet came from, and when. */}
      <p data-print="only" className="text-text-subtle mt-6 text-xs">
        Printed from IdentiPet, City Veterinary Office of Cagayan de Oro, on{" "}
        {pilotDateOf(new Date().toISOString())}.
      </p>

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
