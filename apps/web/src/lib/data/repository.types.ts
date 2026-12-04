import type { NfcTag, Owner, Pet, RegistrationStatus, VaccinationRecord } from "@identipet/domain";

export type OfflineRegisterTag = Pick<NfcTag, "tokenHash" | "label" | "status" | "petId"> & {
  status: Exclude<NfcTag["status"], "issued">;
};

export interface OfflineRegisterDetails {
  tags: OfflineRegisterTag[];
  vaccinations: VaccinationRecord[];
}

/**
 * The read-side contract, shared by both backends.
 *
 * These live apart from either implementation so the two cannot drift into
 * accepting different filters or returning differently-shaped results. A
 * screen calls the same function with the same arguments whether it is reading
 * fixtures or PostgreSQL, and the compiler enforces that rather than a comment
 * promising it.
 */

export interface OwnerFilters {
  search?: string;
  barangayId?: string;
  status?: RegistrationStatus;
}

export interface DuplicateOwnerMatch {
  owner: Owner;
  /** 0 to 1. Exactly 1 for an exact match on the canonical name. */
  score: number;
  exact: boolean;
}

/**
 * How much of a list a screen wants.
 *
 * A register is browsed a page at a time, not held whole: PostgREST caps a
 * response at a thousand rows, and a screen listing every household in one
 * scroll is unusable long before it reaches that.
 *
 * `page` is 1-based because it appears in a URL that a person reads and can
 * type. Out-of-range values are clamped rather than refused — a stale
 * bookmark pointing at page nine of a register that now has three should show
 * the last page, not an error.
 */
export interface PageRequest {
  page?: number;
  pageSize?: number;
  /** Stable ordering for result pickers; recent sorts newest first. */
  order?: "name" | "recent";
}

/** One page of a list, and enough to say where it sits in the whole. */
export interface Page<T> {
  rows: T[];
  /**
   * How many rows the FILTERS match, not how many are on this page.
   *
   * This is what lets a screen say "51–100 of 1,513" — and it is the number
   * the old `owners.length` was silently standing in for, which was correct
   * only while every row fit in one response.
   */
  total: number;
  /** 1-based, and clamped into range. */
  page: number;
  pageSize: number;
  /** At least 1, so an empty register is page 1 of 1 rather than page 1 of 0. */
  pageCount: number;
}

export interface PetFilters {
  barangayId?: string;
  search?: string;
  ownerId?: string;
  species?: Pet["species"];
  status?: RegistrationStatus;
}

export interface DashboardCounts {
  owners: number;
  pets: number;
  activeTags: number;
  pendingVerification: number;
  scansToday: number;
}
