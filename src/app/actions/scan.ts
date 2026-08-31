"use server";

import { DEV_TOKENS, OWNERS, PETS, TAGS } from "@/lib/data/fixtures";
import { parseTagPayload } from "@/lib/domain/tag-token";
import { getViewer } from "@/lib/session/viewer";
import type { PetSpecies, RegistrationStatus, ScanResult } from "@/lib/domain/types";
import { listVaccinationsForPet } from "@/lib/data/repository";
import { vaccinationStanding } from "@/lib/domain/derive";
import type { VaccinationStanding } from "@/lib/domain/types";

/**
 * Resolves a scanned tag payload.
 *
 * This runs on the SERVER deliberately, and will keep running on the server
 * when it is rewritten to call the `resolve_tag` RPC in Chunk 6. Three
 * properties must survive that rewrite:
 *
 *   1. The client never learns anything about a token it did not already hold.
 *      An unknown token gets "unknown" — not a hint, not a near match.
 *   2. The response carries only role-permitted fields. Field personnel get a
 *      minimal summary; contact details are not included in the payload at all
 *      rather than being sent and hidden in the UI.
 *   3. Every outcome is logged, including the failures. Repeated `unknown`
 *      results from one device is exactly the signal that matters.
 *
 * Current limitation: backed by fixtures, so rate limiting and scan logging
 * are not yet real. Both are marked TODO against Chunk 6.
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
  /** Present only when the viewer is entitled to owner contact details. */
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

export async function resolveTagPayload(payload: string): Promise<ScanResolution> {
  const viewer = await getViewer();

  if (!viewer || !viewer.active) {
    return { result: "unauthorized" };
  }

  const parsed = parseTagPayload(payload);
  if (!parsed.ok) {
    // TODO(Chunk 6): log a `malformed` scan_event.
    return { result: "malformed", detail: parsed.detail };
  }

  // TODO(Chunk 6): hash the token and look it up server-side, under a rate limit.
  const tagId = DEV_TOKENS[parsed.token];
  if (!tagId) {
    // TODO(Chunk 6): log an `unknown` scan_event.
    return { result: "unknown" };
  }

  const tag = TAGS.find((t) => t.id === tagId);
  if (!tag) return { result: "unknown" };

  if (tag.status === "replaced" || tag.status === "revoked") {
    return {
      result: "inactive",
      detail:
        tag.status === "replaced"
          ? "This tag has been replaced by a newer one. Check the pet's current collar tag."
          : `This tag was deactivated. ${tag.revokedReason ?? ""}`.trim(),
    };
  }

  const pet = PETS.find((p) => p.id === tag.petId);
  if (!pet) return { result: "unknown" };

  const owner = OWNERS.find((o) => o.id === pet.ownerId) ?? null;
  const standing = vaccinationStanding(await listVaccinationsForPet(pet.id));

  // Field personnel see a minimal summary. Owner contact is omitted from the
  // response entirely — it is not sent and then hidden.
  const includeOwner = viewer.role !== "field_personnel";

  return {
    result: "known",
    pet: {
      petId: pet.id,
      name: pet.name,
      species: pet.species,
      breed: pet.breed,
      color: pet.color,
      distinguishingMarks: pet.distinguishingMarks,
      registrationStatus: pet.registrationStatus,
      vaccinationStanding: standing,
      owner:
        includeOwner && owner
          ? {
              fullName: owner.fullName,
              contactNumber: owner.contactNumber,
              barangayName: owner.barangayName,
            }
          : null,
    },
  };
}
