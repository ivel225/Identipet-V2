import { LiveSearchInput } from "@/components/ui/live-search-input";
import { OpenPetTiming } from "@/components/perf/open-pet-timing";
import Link from "next/link";
import { Suspense } from "react";
import {
  ButtonLink,
  Card,
  PageHeader,
  RegistrationBadge,
  VaccinationBadge,
} from "@/components/ui/primitives";
import { EmptyState, ListSkeleton, NoResultsState } from "@/components/ui/states";
import { ChevronRightMark } from "@/components/ui/icons";
import { getOwner, listPetsPage, listVaccinationsForPet } from "@/lib/data/repository";
import { getViewer } from "@/lib/session/viewer";
import { pageParam, pageSizeParam } from "@/lib/data/page-request";
import { Pagination } from "@/components/ui/pagination";
import { formatAge, missingPetInfo, vaccinationStanding } from "@identipet/domain";
import { MissingInfo } from "@/components/ui/missing-info";
import type { PetSpecies } from "@identipet/domain";
import { AnnounceResults, ResultStatus } from "@/components/ui/result-announcer";
import { matchSentence } from "@/components/ui/result-sentence";

const STATUS_ID = "pet-search-status";

export const metadata = { title: "Pets" };

const SPECIES_OPTIONS: { value: PetSpecies | ""; label: string }[] = [
  { value: "", label: "All species" },
  { value: "dog", label: "Dogs" },
  { value: "cat", label: "Cats" },
  { value: "other", label: "Other" },
];

function asSpecies(value: unknown): PetSpecies | undefined {
  return value === "dog" || value === "cat" || value === "other" ? value : undefined;
}

/**
 * The part of this page that waits on data.
 *
 * Split out so the header and the search form paint immediately while the
 * records stream in behind a skeleton.
 *
 * Every route here is `force-dynamic` — the CSP nonce requires it — so each
 * navigation is a server round trip. Without a Suspense boundary, Next holds
 * the PREVIOUS page on screen until the whole payload arrives, so a tap
 * appears to do nothing at all. On a laptop that is imperceptible; on the
 * network this pilot actually runs on it is the exact failure the brief's
 * two-second budget exists to prevent.
 */
async function PetResults({
  query,
  species,
  page,
  pageSize,
}: {
  query?: string;
  species?: PetSpecies;
  page?: number;
  pageSize?: number;
}) {
  /*
    Paged, and this page needed it more than the owners one did.

    Each animal costs an owner read and a vaccination read below, so listing
    the whole register was N+1 twice over across every household in the city.
    Fifty rows bounds that to something the two-second budget can hold.
  */
  const result = await listPetsPage({ search: query, species }, { page, pageSize });

  const rows = await Promise.all(
    result.rows.map(async (pet) => ({
      pet,
      owner: await getOwner(pet.ownerId),
      standing: vaccinationStanding(await listVaccinationsForPet(pet.id)),
    })),
  );

  // Said only for a typed search; see owners/page.tsx.
  const announce = query ? (
    <AnnounceResults
      target={STATUS_ID}
      message={matchSentence(result.total, "animal", "animals", query)}
    />
  ) : null;

  if (result.total === 0) {
    return query || species ? (
      <>
        {announce}
        <NoResultsState query={query} />
      </>
    ) : (
      <EmptyState
        title="No pets registered yet"
        description="Registered animals will appear here once staff or field personnel add them."
      />
    );
  }

  return (
    <>
      {announce}
      {/* One list, rules between records — see the note in owners/page.tsx. */}
      <Card className="!p-0" elevation="resting">
        <ul data-testid="register-list" className="divide-border-base divide-y">
          {rows.map(({ pet, owner, standing }) => (
            <li key={pet.id}>
              <Link
                href={`/pets/${pet.id}`}
                className="group hover:bg-surface-sunken flex items-center gap-4 px-4 py-3.5 transition-colors duration-150 ease-[cubic-bezier(0.16,1,0.3,1)]"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                    <span className="group-hover:text-primary font-medium transition-colors">
                      {pet.name}
                    </span>
                    <RegistrationBadge status={pet.registrationStatus} />
                    <VaccinationBadge standing={standing} />
                    <MissingInfo items={missingPetInfo(pet)} />
                  </div>
                  <p className="text-text-muted mt-1 truncate text-sm">
                    {[pet.breed, pet.color, formatAge(pet.birthDate)].filter(Boolean).join(" · ")}
                  </p>
                  {owner ? (
                    <p className="text-text-subtle mt-0.5 truncate text-xs">
                      Owner: {owner.fullName}
                    </p>
                  ) : null}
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

      {/* The count lives here now — see the note in owners/page.tsx. */}
      <Pagination
        page={result}
        base="/pets"
        params={{ q: query, species, pageSize: pageSize ? String(pageSize) : undefined }}
        noun={{ one: "pet", many: "pets" }}
        matching={query}
      />
    </>
  );
}

export default async function PetsPage({ searchParams }: PageProps<"/pets">) {
  // Nobody signed in: let the layout's redirect answer. See owners/page.tsx.
  if (!(await getViewer())) return null;

  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : undefined;
  const species = asSpecies(params.species);
  const page = pageParam(params.page);
  const pageSize = pageSizeParam(params.pageSize);

  return (
    <>
      {/* Times opening a pet from this list, for performance timing. */}
      <OpenPetTiming />
      <PageHeader
        title="Pets"
        description="Registered animals in the pilot area."
        actions={<ButtonLink href="/pets/new">Register pet</ButtonLink>}
      />

      {/* A row of its own for the search box on a phone. See owners/page.tsx. */}
      <form role="search" className="mb-4 flex flex-wrap gap-2 sm:flex-nowrap">
        <label htmlFor="pet-search" className="sr-only">
          Search pets by name, breed, colour or distinguishing marks
        </label>
        <LiveSearchInput
          id="pet-search"
          name="q"
          type="search"
          defaultValue={query ?? ""}
          placeholder="Search by name, breed or markings"
          className="border-border-strong bg-surface-raised min-h-11 min-w-0 basis-full rounded-lg border px-3 py-2 text-sm sm:flex-1 sm:basis-auto"
        />

        <label htmlFor="pet-species" className="sr-only">
          Filter by species
        </label>
        <select
          id="pet-species"
          name="species"
          defaultValue={species ?? ""}
          className="border-border-strong bg-surface-raised min-h-11 min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm sm:flex-none"
        >
          {SPECIES_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        <button
          type="submit"
          className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover min-h-11 shrink-0 rounded-lg px-4 py-2 text-sm font-medium"
        >
          Search
        </button>
      </form>
      <ResultStatus id={STATUS_ID} />

      {/*
        Keyed on the query, so changing the search re-suspends and shows the
        skeleton again. Without the key React keeps the previous results on
        screen for the whole of the next fetch, which reads as a search that
        silently ignored you.
      */}
      <Suspense key={`${query ?? ""}|${species ?? ""}|${page ?? 1}`} fallback={<ListSkeleton />}>
        <PetResults query={query} species={species} page={page} pageSize={pageSize} />
      </Suspense>
    </>
  );
}
