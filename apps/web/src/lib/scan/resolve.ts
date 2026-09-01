import { listVaccinationsForPet } from "@/lib/data/repository";
import { store } from "@/lib/data/store";
import { hashTagToken } from "@/lib/tags/token";
import { parseTagPayload, toTagPayload, vaccinationStanding } from "@identipet/domain";
import type { ScanResolution, ScannedPetSummary, UserRole } from "@identipet/domain";

// The response shape is the shared wire contract, not a web-local type — the
// Expo app consumes the identical definition.
export type { ScanResolution, ScannedPetSummary };

/**
 * Tag resolution — the single implementation.
 *
 * Called by BOTH the web Server Action and the /api/scan/resolve endpoint the
 * mobile app uses. Having one copy is the point: a scan must return the same
 * fields, and refuse in the same way, regardless of which client asked. Two
 * implementations would eventually disagree about whether Field Personnel see
 * an owner's phone number.
 *
 * Three properties this must preserve when it is rewritten to call the
 * `resolve_tag` RPC in Chunk 6:
 *
 *   1. An unknown token yields "unknown" and nothing else — no hint, no near
 *      match, no distinction between "never existed" and "belongs to someone
 *      you may not see".
 *   2. Role-permitted fields only. Owner contact is OMITTED from the payload
 *      for Field Personnel, not sent and hidden client-side.
 *   3. Every outcome is logged, failures included. Repeated `unknown` results
 *      from one device is precisely the signal worth having.
 */

export interface ScanViewer {
  role: UserRole;
  active: boolean;
}

export async function resolveScan(
  payload: string,
  viewer: ScanViewer | null,
): Promise<ScanResolution> {
  if (!viewer || !viewer.active) {
    return { result: "unauthorized" };
  }

  // Normalise server-side too. Clients already do this, but the endpoint is
  // public to any caller and should accept a bare token or a full payload
  // identically rather than depending on a well-behaved client.
  const parsed = parseTagPayload(toTagPayload(payload));
  if (!parsed.ok) {
    // TODO(Chunk 6): log a `malformed` scan_event.
    return { result: "malformed", detail: parsed.detail };
  }

  // Hash the scanned token and look up by digest. The plaintext is never
  // stored, so this is the only way a tag can be resolved — and it means a
  // leaked database yields nothing writable to a blank tag.
  // TODO(Chunk 6): apply the rate limit once the resolver is an RPC.
  const tokenHash = hashTagToken(parsed.token);
  const tag = store().tags.find((t) => t.tokenHash === tokenHash);

  if (!tag) {
    // TODO(Chunk 6): log an `unknown` scan_event.
    return { result: "unknown" };
  }

  if (tag.status === "replaced" || tag.status === "revoked") {
    return {
      result: "inactive",
      detail:
        tag.status === "replaced"
          ? "This tag has been replaced by a newer one. Check the pet's current collar tag."
          : `This tag was deactivated. ${tag.revokedReason ?? ""}`.trim(),
    };
  }

  const pet = store().pets.find((p) => p.id === tag.petId);
  if (!pet) return { result: "unknown" };

  const owner = store().owners.find((o) => o.id === pet.ownerId) ?? null;
  const standing = vaccinationStanding(await listVaccinationsForPet(pet.id));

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
