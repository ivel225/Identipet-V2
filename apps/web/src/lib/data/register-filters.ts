import type { Barangay, PetSpecies, RegistrationStatus } from "@identipet/domain";

export const STATUS_OPTIONS = [
  { value: "", label: "Any status" },
  { value: "verified", label: "Verified" },
  { value: "pending", label: "Pending" },
  { value: "draft", label: "Draft" },
  { value: "rejected", label: "Rejected" },
] as const;

export const SPECIES_OPTIONS = [
  { value: "", label: "Any species" },
  { value: "dog", label: "Dogs" },
  { value: "cat", label: "Cats" },
  { value: "other", label: "Other" },
] as const;

export interface RegisterFilters {
  query?: string;
  barangayId?: string;
  status?: RegistrationStatus;
  species?: PetSpecies;
}

export function parseRegisterFilters(
  params: Record<string, string | string[] | undefined>,
  barangays: readonly Pick<Barangay, "id">[],
  includeSpecies = false,
): RegisterFilters {
  const status = STATUS_OPTIONS.find(({ value }) => value === params.status)?.value || undefined;
  const species = includeSpecies
    ? SPECIES_OPTIONS.find(({ value }) => value === params.species)?.value || undefined
    : undefined;
  const barangayId = barangays.find(({ id }) => id === params.barangay)?.id;
  const query = typeof params.q === "string" ? params.q.trim() || undefined : undefined;
  return { query, barangayId, status, species };
}

export function hasRegisterFilters({ query, barangayId, status, species }: RegisterFilters) {
  return Boolean(query || barangayId || status || species);
}

export function registerFilterParams(filters: RegisterFilters, pageSize?: number) {
  return {
    q: filters.query,
    barangay: filters.barangayId,
    status: filters.status,
    species: filters.species,
    pageSize: pageSize ? String(pageSize) : undefined,
  };
}
