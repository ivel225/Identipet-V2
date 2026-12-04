import Link from "next/link";
import { notFound } from "next/navigation";
import {
  ButtonLink,
  Card,
  Field,
  PageHeader,
  RegistrationBadge,
  SectionLabel,
  VaccinationBadge,
} from "@/components/ui/primitives";
import { ChevronRightMark } from "@/components/ui/icons";
import { EmptyState } from "@/components/ui/states";
import {
  findPossibleDuplicateOwners,
  getOwner,
  listBarangayBoundaries,
  listBarangays,
  listPetsForOwner,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { can, DEFAULT_PAGE_SIZE, isAreaGeometry } from "@identipet/domain";
import { formatAge, missingOwnerInfo, vaccinationStanding } from "@identipet/domain";
import { MissingInfo } from "@/components/ui/missing-info";
import { ArchivePanel } from "@/components/archive/archive-panel";
import { LocationCapture } from "@/components/location/location-capture";
import { getHouseholdLocation, locationAccessBasis } from "@/lib/location/access";
import { getViewer } from "@/lib/session/viewer";
import { pageArray } from "@/lib/data/array-page";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";
import { safeReturnTo } from "@/lib/navigation/return-to";

/*
  Not the owner's name. A tab title lands in browser history and in the
  window list, and a household's full name has no business in either.
*/
export const metadata = { title: "Household record" };

/** A barangay's name and outline, by id, or null when either is missing. */
async function barangayOutlineFor(barangayId: string) {
  const [barangays, outlines] = await Promise.all([listBarangays(), listBarangayBoundaries()]);
  const code = barangays.find((b) => b.id === barangayId)?.code;
  const outline = outlines.find((o) => o.code === code);
  return outline && isAreaGeometry(outline.geometry)
    ? { name: outline.name, geometry: outline.geometry }
    : null;
}

export default async function OwnerDetailPage({ params, searchParams }: PageProps<"/owners/[id]">) {
  const [{ id }, query] = await Promise.all([params, searchParams]);

  const [viewer, owner] = await Promise.all([getViewer(), getOwner(id)]);
  if (!owner) notFound();
  if (!viewer) return null;

  const [allPets, duplicates] = await Promise.all([
    listPetsForOwner(owner.id),
    findPossibleDuplicateOwners(owner.firstName, owner.lastName, owner.id),
  ]);
  const petsPage = pageArray(allPets, {
    page: pageParam(query.petsPage),
    pageSize: pageSizeParam(query.pageSize),
  });
  const pets = petsPage.rows;
  const ownerReturnParams = new URLSearchParams();
  if (petsPage.page > 1) ownerReturnParams.set("petsPage", String(petsPage.page));
  if (petsPage.pageSize !== DEFAULT_PAGE_SIZE) {
    ownerReturnParams.set("pageSize", String(petsPage.pageSize));
  }
  if (typeof query.returnTo === "string") ownerReturnParams.set("returnTo", query.returnTo);
  const ownerReturnTo = `/owners/${owner.id}${ownerReturnParams.size ? `?${ownerReturnParams}` : ""}`;

  const petsWithStanding = await Promise.all(
    pets.map(async (pet) => ({
      pet,
      standing: vaccinationStanding(await listVaccinationsForPet(pet.id)),
    })),
  );

  // Coordinates come from the entitlement-checked read, never from the owner
  // record itself — the same separation the database enforces with a
  // column-level revoke.
  const locationViewer = {
    id: viewer.profile.id,
    role: viewer.role,
    grants: viewer.grants,
    active: viewer.active,
  };
  /*
    Both awaited, and in parallel. The Supabase path makes each of these a
    round trip — one of them an RPC that also records the access — so running
    them in sequence would add a needless hop to a page that already waits on
    the owner, its pets and their vaccination history.
  */
  const [householdLocation, accessBasis] = await Promise.all([
    getHouseholdLocation(owner.id, locationViewer),
    locationAccessBasis(owner.id, locationViewer),
  ]);

  /*
    The outline of the barangay on the record, so the location form can say
    when a point falls outside it. Only fetched for somebody who can capture a
    location at all; the outline is public geography, but eighty of them is a
    round trip nobody else on this page needs.
  */
  const canAmend = can(viewer, "edit_verified_records");
  const householdBarangay =
    accessBasis === "none" || !canAmend || !owner.barangayId
      ? null
      : await barangayOutlineFor(owner.barangayId);

  const canShowOnMap =
    owner.hasHouseholdLocation &&
    can(viewer, "view_aggregate_map") &&
    can(viewer, "view_exact_location");

  return (
    <>
      <PageHeader
        parent={{ href: safeReturnTo(query.returnTo, "/owners"), label: "Back to list" }}
        title={owner.fullName}
        description="Owner and household record"
        updatedAt={owner.updatedAt}
        actions={
          <>
            {canShowOnMap ? (
              /*
                A link, and it carries the owner id rather than the
                coordinates. The map resolves the point server-side through
                the same entitlement-checked read this page used — so the
                household's doorstep never enters a URL, browser history, a
                proxy log, or the next request's `Referer`.
              */
              <ButtonLink href={`/map?owner=${owner.id}`} variant="secondary">
                Show on the map
              </ButtonLink>
            ) : null}
            {canAmend ? (
              <ButtonLink href={`/owners/${owner.id}/edit`} variant="secondary">
                Edit
              </ButtonLink>
            ) : null}
            {can(viewer, "register_records") ? (
              <ButtonLink href={`/pets/new?ownerId=${owner.id}`}>Add pet</ButtonLink>
            ) : null}
          </>
        }
      />

      {/*
        What this record still lacks, in the owners list's own amber "No …"
        labels, before anything else on the page is read as complete.
      */}
      <div data-print="hide" className="-mt-2 mb-4 flex flex-wrap gap-x-3 gap-y-1">
        <MissingInfo items={missingOwnerInfo(owner)} />
      </div>

      {duplicates.length > 0 ? (
        <div
          role="status"
          className="border-warning/40 bg-warning-soft text-warning mb-4 rounded-xl border p-3 text-sm"
        >
          <p className="font-medium">Possible duplicate record</p>
          <p className="mt-0.5">
            {/*
              "Similar", not "shares this name". The check is trigram-based, so
              a match may be a near-miss rather than an identical string, and
              telling staff the names are the same when they visibly are not
              makes the warning look broken.
            */}
            {duplicates.length} other{" "}
            {duplicates.length === 1 ? "household looks similar" : "households look similar"}:{" "}
            {duplicates.map(({ owner: d, exact }, i) => (
              <span key={d.id}>
                {i > 0 ? ", " : ""}
                <Link href={`/owners/${d.id}`} className="underline">
                  {d.fullName}
                </Link>
                {exact ? " (identical name)" : ""}
              </span>
            ))}
            . Confirm these are different households before adding new records.
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <section aria-labelledby="contact">
          <SectionLabel id="contact">Contact</SectionLabel>
          <Card>
            <dl className="grid grid-cols-2 gap-4">
              <Field label="Status">
                <RegistrationBadge status={owner.registrationStatus} />
              </Field>
              <Field label="Contact number">
                {owner.contactNumber ? (
                  <a
                    href={`tel:${owner.contactNumber.replace(/[^+\d]/g, "")}`}
                    className="text-primary hover:text-primary-hover underline underline-offset-2"
                  >
                    {owner.contactNumber}
                  </a>
                ) : (
                  "—"
                )}
              </Field>
              <Field label="Email">
                {owner.email ? (
                  <a
                    href={`mailto:${owner.email}`}
                    className="text-primary hover:text-primary-hover underline underline-offset-2"
                  >
                    {owner.email}
                  </a>
                ) : (
                  "—"
                )}
              </Field>
              <Field label="Barangay">{owner.barangayName ?? "—"}</Field>
              <Field label="Address">{owner.addressLine ?? "—"}</Field>
            </dl>
          </Card>
        </section>

        <section aria-labelledby="household">
          <SectionLabel id="household">Registered household location</SectionLabel>
          <Card>
            <LocationCapture
              ownerId={owner.id}
              existing={householdLocation}
              accessBasis={accessBasis}
              canCapture={canAmend}
              barangay={householdBarangay}
            />
          </Card>
        </section>
      </div>

      <section aria-labelledby="pets" className="mt-6">
        <SectionLabel id="pets">Pets in this household</SectionLabel>

        {petsWithStanding.length === 0 ? (
          <EmptyState
            title="No pets recorded"
            description="This household has no registered animals yet."
          />
        ) : (
          <>
            <Card className="!p-0" elevation="resting">
              <ul className="divide-border-base divide-y">
                {petsWithStanding.map(({ pet, standing }) => (
                  <li key={pet.id}>
                    <Link
                      href={`/pets/${pet.id}?returnTo=${encodeURIComponent(ownerReturnTo)}`}
                      className="group hover:bg-surface-sunken flex items-center gap-4 px-4 py-3.5 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                          <span className="group-hover:text-primary font-medium transition-colors">
                            {pet.name}
                          </span>
                          <RegistrationBadge status={pet.registrationStatus} />
                          <VaccinationBadge standing={standing} />
                        </div>
                        <p className="text-text-muted mt-1 truncate text-sm">
                          {[
                            pet.species === "other" ? "Other" : pet.species,
                            pet.breed,
                            formatAge(pet.birthDate),
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                      </div>
                      <ChevronRightMark
                        size={16}
                        className="text-text-subtle group-hover:text-primary shrink-0 transition-transform duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </Card>
            <Pagination
              page={petsPage}
              base={`/owners/${owner.id}`}
              params={{
                returnTo: typeof query.returnTo === "string" ? query.returnTo : undefined,
                pageSize: typeof query.pageSize === "string" ? query.pageSize : undefined,
              }}
              pageParamName="petsPage"
              noun={{ one: "pet in this household", many: "pets in this household" }}
            />
          </>
        )}
      </section>

      <ArchivePanel
        kind="owner"
        id={owner.id}
        name={owner.fullName}
        archivedAt={owner.archivedAt}
        archiveReason={owner.archiveReason}
        canArchive={can(viewer, "edit_verified_records")}
      />
    </>
  );
}
