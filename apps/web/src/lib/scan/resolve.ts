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
  /** Profile id of the person scanning. Needed to attribute the scan_event. */
  id: string;
  role: UserRole;
  active: boolean;
}

/**
 * Narrows a full session to just what scan resolution needs.
 *
 * Keeps the resolver independent of the session shape, so replacing the dev
 * session with a real Supabase one touches this function and nothing else.
 */
export function toScanViewer(
  session: { profile: { id: string }; role: UserRole; active: boolean } | null,
): ScanViewer | null {
  if (!session) return null;
  return { id: session.profile.id, role: session.role, active: session.active };
}

/**
 * Records the outcome of a scan.
 *
 * EVERY outcome is logged, not just the successful ones. Repeated `unknown`
 * results from one device is precisely the signal worth having - it is what a
 * stack of cloned or counterfeit tags looks like from the server side. It also
 * feeds the rule that lets Field Personnel see an exact household location
 * only after a valid scan of that household's pet.
 */
function recordScan(input: {
  actorId: string | null;
  petId: string | null;
  result: ScanResolution["result"];
}): void {
  const events = store().scanEvents;
  events.push({
    id: String(events.length + 1),
    occurredAt: new Date().toISOString(),
    petId: input.petId,
    actorId: input.actorId,
    result: input.result,
    source: "online",
  });
}

/**
 * Record that a caller was refused for exceeding its budget.
 *
 * Separate from `resolveScan` because a refused request must not run any of
 * the resolution it was refused — no tag lookup, no entitlement grant. It only
 * leaves the fact that the refusal happened.
 *
 * Called at most once per staff member per window. Recording every refusal
 * would let the flood fill the audit trail, which is most of what the limit is
 * defending against; recording none would let a rogue device hammer the
 * register and leave no trace at all in a system whose purpose is to be
 * auditable. The limiter decides which refusals are worth a row.
 */
export function recordRateLimitedScan(actorId: string): void {
  recordScan({ actorId, petId: null, result: "rate_limited" });
}

export async function resolveScan(
  payload: string,
  viewer: ScanViewer | null,
): Promise<ScanResolution> {
  if (!viewer || !viewer.active) {
    recordScan({ actorId: viewer?.id ?? null, petId: null, result: "unauthorized" });
    return { result: "unauthorized" };
  }

  // Normalise server-side too. Clients already do this, but the endpoint is
  // public to any caller and should accept a bare token or a full payload
  // identically rather than depending on a well-behaved client.
  const parsed = parseTagPayload(toTagPayload(payload));
  if (!parsed.ok) {
    recordScan({ actorId: viewer.id, petId: null, result: "malformed" });
    return { result: "malformed", detail: parsed.detail };
  }

  // Hash the scanned token and look up by digest. The plaintext is never
  // stored, so this is the only way a tag can be resolved — and it means a
  // leaked database yields nothing writable to a blank tag.
  // TODO(Chunk 6): apply the rate limit once the resolver is an RPC.
  const tokenHash = hashTagToken(parsed.token);
  const tag = store().tags.find((t) => t.tokenHash === tokenHash);

  if (!tag) {
    recordScan({ actorId: viewer.id, petId: null, result: "unknown" });
    return { result: "unknown" };
  }

  if (tag.status === "replaced" || tag.status === "revoked") {
    recordScan({ actorId: viewer.id, petId: tag.petId, result: "inactive" });
    return {
      result: "inactive",
      detail:
        tag.status === "replaced"
          ? "This tag has been replaced by a newer one. Check the pet's current collar tag."
          : `This tag was deactivated. ${tag.revokedReason ?? ""}`.trim(),
    };
  }

  const pet = store().pets.find((p) => p.id === tag.petId);
  if (!pet) {
    recordScan({ actorId: viewer.id, petId: null, result: "unknown" });
    return { result: "unknown" };
  }

  recordScan({ actorId: viewer.id, petId: pet.id, result: "known" });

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
