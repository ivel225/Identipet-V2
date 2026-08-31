import type { PetSpecies, RegistrationStatus, ScanResult, VaccinationStanding } from "./types";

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

export type ScanResolution =
  | { result: Extract<ScanResult, "known">; pet: ScannedPetSummary }
  | { result: Extract<ScanResult, "unknown"> }
  | { result: Extract<ScanResult, "inactive">; detail: string }
  | { result: Extract<ScanResult, "unauthorized"> }
  | { result: Extract<ScanResult, "malformed">; detail: string }
  | { result: Extract<ScanResult, "rate_limited">; retryAfterSeconds: number };

/** Header carrying the development role. Removed when real auth lands. */
export const DEV_ROLE_HEADER = "x-identipet-dev-role";

/** Path of the resolution endpoint, so clients cannot mistype it. */
export const SCAN_RESOLVE_PATH = "/api/scan/resolve";
