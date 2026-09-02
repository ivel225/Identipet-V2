import type { Owner, Pet, RegistrationStatus } from "@identipet/domain";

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

export interface PetFilters {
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
