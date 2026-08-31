import Link from "next/link";
import {
  ButtonLink,
  Card,
  PageHeader,
  RegistrationBadge,
  VaccinationBadge,
} from "@/components/ui/primitives";
import { EmptyState, NoResultsState } from "@/components/ui/states";
import { getOwner, listPets, listVaccinationsForPet } from "@/lib/data/repository";
import { formatAge, vaccinationStanding } from "@/lib/domain/derive";
import type { PetSpecies } from "@/lib/domain/types";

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

export default async function PetsPage({ searchParams }: PageProps<"/pets">) {
  const params = await searchParams;
  const query = typeof params.q === "string" ? params.q : undefined;
  const species = asSpecies(params.species);

  const pets = await listPets({ search: query, species });

  const rows = await Promise.all(
    pets.map(async (pet) => ({
      pet,
      owner: await getOwner(pet.ownerId),
      standing: vaccinationStanding(await listVaccinationsForPet(pet.id)),
    })),
  );

  return (
    <>
      <PageHeader
        title="Pets"
        description="Registered animals in the pilot area."
        actions={<ButtonLink href="/pets/new">Register pet</ButtonLink>}
      />

      <form role="search" className="mb-4 flex flex-wrap gap-2">
        <label htmlFor="pet-search" className="sr-only">
          Search pets by name, breed, colour or distinguishing marks
        </label>
        <input
          id="pet-search"
          name="q"
          type="search"
          defaultValue={query ?? ""}
          placeholder="Search by name, breed or markings"
          className="border-border-strong bg-surface-raised min-w-0 flex-1 rounded-lg border px-3 py-2 text-sm"
        />

        <label htmlFor="pet-species" className="sr-only">
          Filter by species
        </label>
        <select
          id="pet-species"
          name="species"
          defaultValue={species ?? ""}
          className="border-border-strong bg-surface-raised rounded-lg border px-3 py-2 text-sm"
        >
          {SPECIES_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>

        <button
          type="submit"
          className="bg-primary text-primary-fg hover:bg-primary-hover rounded-lg px-3.5 py-2 text-sm font-medium"
        >
          Search
        </button>
      </form>

      {rows.length === 0 ? (
        query || species ? (
          <NoResultsState query={query} />
        ) : (
          <EmptyState
            title="No pets registered yet"
            description="Registered animals will appear here once staff or field personnel add them."
          />
        )
      ) : (
        <>
          <p aria-live="polite" className="text-text-subtle mb-2 text-xs">
            {rows.length} {rows.length === 1 ? "pet" : "pets"}
          </p>

          <ul className="space-y-2">
            {rows.map(({ pet, owner, standing }) => (
              <li key={pet.id}>
                <Link href={`/pets/${pet.id}`} className="block rounded-xl">
                  <Card className="hover:border-border-strong transition-colors">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium">{pet.name}</span>
                      <RegistrationBadge status={pet.registrationStatus} />
                      <VaccinationBadge standing={standing} />
                    </div>
                    <p className="text-text-muted mt-1 text-sm">
                      {[pet.breed, pet.color, formatAge(pet.birthDate)].filter(Boolean).join(" · ")}
                    </p>
                    {owner ? (
                      <p className="text-text-subtle mt-0.5 text-xs">Owner: {owner.fullName}</p>
                    ) : null}
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}
