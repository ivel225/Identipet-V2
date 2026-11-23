import type {
  PetSpecies,
  RegistrationStatus,
  ScanResult,
  TagStatus,
  VaccinationStanding,
} from "./types";

/**
 * The wire contract for tag resolution.
 *
 * Lives here rather than in either app because it is the agreement BETWEEN
 * them: the web server produces it, and both the web client and the Expo app
 * consume it. If it lived in apps/web, the mobile app would need its own copy,
 * and the two would drift the first time a field is added.
 *
 * Note what the contract makes structurally impossible: when `owner` is null
 * there is no owner data in the response at all. Field Personnel are not sent
 * a phone number that the UI then declines to render — the server simply does
 * not include it. A client bug cannot leak what was never transmitted.
 */

export interface ScannedPetSummary {
  petId: string;
  name: string;
  species: PetSpecies;
  breed: string | null;
  color: string | null;
  distinguishingMarks: string | null;
  registrationStatus: RegistrationStatus;
  vaccinationStanding: VaccinationStanding;
  /** Present only when the caller is entitled to owner contact details. */
  owner: {
    fullName: string;
    contactNumber: string | null;
    barangayName: string | null;
  } | null;
}

export type ScanResolution = {
  /** Present for recorded NFC requests carrying a client event ID. */
  clientEventId?: string;
  persistedAt?: string;
} & (
  | { result: Extract<ScanResult, "known">; pet: ScannedPetSummary }
  | { result: Extract<ScanResult, "unknown"> }
  | { result: Extract<ScanResult, "inactive">; detail: string }
  | { result: Extract<ScanResult, "unauthorized"> }
  | { result: Extract<ScanResult, "malformed">; detail: string }
  | { result: Extract<ScanResult, "rate_limited">; retryAfterSeconds: number }
  /**
   * Stock: a numbered tag linked to no animal yet. Carries the ID printed on
   * it and whether it still has to be scanned back — nothing about any pet,
   * because there is none, and nothing a scanner could use to find one.
   */
  | {
      result: Extract<ScanResult, "unassigned">;
      label: string | null;
      awaitingVerification: boolean;
    }
);

/** Header carrying the development role. Removed when real auth lands. */
export const DEV_ROLE_HEADER = "x-identipet-dev-role";

/** Path of the resolution endpoint, so clients cannot mistype it. */
export const SCAN_RESOLVE_PATH = "/api/scan/resolve";

/**
 * What a scanned tag resolves to, given the register's state.
 *
 * The four-branch rule that decides `known` / `inactive` / `unknown`, written
 * once. It lives here rather than in either backend because it is exactly what
 * this package is for: the fixture store and `public.resolve_scan` must reach
 * the same answer, and a rule written once in TypeScript and once in PL/pgSQL
 * is a rule that drifts — silently, because no single test exercises both. The
 * SQL is the version that runs in the pilot; this is the version that is
 * tested.
 *
 * Authorisation is NOT part of it. Whether the caller is active staff is
 * settled before a tag is looked up, and folding it in would make a privacy
 * decision depend on a function whose other inputs are about hardware.
 */
export interface ScanSubject {
  /** The tag, if one carries the scanned digest. */
  tag: { status: TagStatus; petId: string | null } | null;
  /**
   * Whether the tag's animal is a live record.
   *
   * `false` covers both "archived" and "no such pet", deliberately: they are
   * the same answer to a caller, and telling them apart discloses that a
   * withdrawn record exists.
   */
  petIsLive: boolean;
}

export interface ScanOutcome {
  result: Extract<ScanResult, "known" | "inactive" | "unknown" | "unassigned">;
  /** The animal to name, or null. Null is part of the privacy rule, not a gap. */
  petId: string | null;
}

export function resolveScanOutcome({ tag, petIsLive }: ScanSubject): ScanOutcome {
  // No such tag. The caller records it, because a run of these from one device
  // is what a stack of cloned or counterfeit tags looks like from the server.
  if (!tag) return { result: "unknown", petId: null };

  /*
    Stock — a numbered tag linked to no animal. Still in service (issued or
    active) it reads `unassigned`; retired it reads `inactive`. Neither names a
    pet, because there is none, which also keeps both out of the entitlement
    `can_view_exact_location` grants on `known` scans.
  */
  if (tag.petId === null) {
    return {
      result: tag.status === "issued" || tag.status === "active" ? "unassigned" : "inactive",
      petId: null,
    };
  }

  /*
    Issued, revoked or replaced. The animal IS named: staff holding a retired
    collar need to know which record it belonged to, and the tag was
    legitimately issued for that animal in the first place.
  */
  if (tag.status !== "active") return { result: "inactive", petId: tag.petId };

  /*
    An active tag on an archived animal reads as UNKNOWN, and this branch
    exists for that distinction alone.

    `inactive` NAMES a pet — in the OUTCOME, which is what `scan_events`
    records and what `can_view_exact_location` later looks for. It is not what
    the scanner is shown: the `inactive` response carries a sentence about the
    tag and no animal at all. The distinction being protected here is therefore
    the `known` branch, which returns the animal's details in full, and
    answering `unknown` rather than `inactive` is what keeps an archived record
    from being confirmed to exist by the shape of the reply.

    The branch order means a RETIRED tag on an archived animal still answers
    `inactive` and still records the pet id. That is deliberate and safe for
    the same reason: nothing about the animal reaches the caller, and the
    entitlement `can_view_exact_location` grants is keyed on `known` scans
    only. `pnpm check:scan-parity` prints all nine combinations, so this is
    visible rather than something a reader has to reconstruct from the order of
    two `if`s.
  */
  if (!petIsLive) return { result: "unknown", petId: null };

  return { result: "known", petId: tag.petId };
}
