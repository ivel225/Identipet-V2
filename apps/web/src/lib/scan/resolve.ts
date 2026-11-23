import { listVaccinationsForPet } from "@/lib/data/repository";
import { findTagByLabel, findTagByTokenHash, getOwner, getPet } from "@/lib/data/repository";
import { recordScanRefusal, resolveTagToken } from "@/lib/data/writes";
import { hashTagToken } from "@/lib/tags/token";
import {
  looksLikeTagLabel,
  parseTagLabel,
  parseTagPayload,
  toTagPayload,
  vaccinationStanding,
} from "@identipet/domain";
import type { NfcTag, Pet, ScanResolution, ScannedPetSummary, Viewer } from "@identipet/domain";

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

export interface ScanViewer extends Viewer {
  /** Profile id of the person scanning. Needed to attribute the scan_event. */
  id: string;
}

/**
 * Narrows a full session to just what scan resolution needs.
 *
 * Keeps the resolver independent of the session shape, so replacing the dev
 * session with a real Supabase one touches this function and nothing else.
 */
export function toScanViewer(
  session: (Viewer & { profile: { id: string } }) | null,
): ScanViewer | null {
  if (!session) return null;
  return {
    id: session.profile.id,
    role: session.role,
    active: session.active,
    grants: session.grants,
  };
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
async function recordScan(input: {
  actorId: string | null;
  petId: string | null;
  result: ScanResolution["result"];
}): Promise<void> {
  /*
    Only refusals reach here, and only ones decided BEFORE any tag was looked
    up: malformed, rate-limited, unauthorized. The outcomes that name a pet —
    known, inactive, unknown — are written by `resolveTagDigest`, which decided
    them.

    That split is the whole point. `scan_events` rows are what
    `can_view_exact_location` reads to decide whether field personnel may see a
    household's address, so anything able to write a `known` row naming a pet
    can hand itself that household. This path cannot: `pet_id` is discarded and
    the Supabase side re-checks the outcome in SQL.
  */
  await recordScanRefusal(input.actorId, input.result);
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
export async function recordRateLimitedScan(actorId: string): Promise<void> {
  await recordScan({ actorId, petId: null, result: "rate_limited" });
}

export async function resolveScan(
  payload: string,
  viewer: ScanViewer | null,
  clientEventId?: string,
): Promise<ScanResolution> {
  if (!viewer || !viewer.active) {
    await recordScan({ actorId: viewer?.id ?? null, petId: null, result: "unauthorized" });
    return { result: "unauthorized" };
  }

  /*
    A printed tag ID (CDO-000001), typed by staff.

    Resolved by label, and deliberately WITHOUT writing a scan_event: those rows
    grant field personnel a household's exact location, and labels are short,
    sequential and printed where anyone can read them. A typed ID answers
    "which animal is this" — with the same role-limited fields as a scan — but
    only a tag actually read grants location access. The per-staff scan rate
    limit still applies on the device route.
  */
  if (looksLikeTagLabel(payload)) return resolveTagLabel(payload, viewer);

  // Normalise server-side too. Clients already do this, but the endpoint is
  // public to any caller and should accept a bare token or a full payload
  // identically rather than depending on a well-behaved client.
  const parsed = parseTagPayload(toTagPayload(payload));
  if (!parsed.ok) {
    if (!clientEventId) {
      await recordScan({ actorId: viewer.id, petId: null, result: "malformed" });
      return { result: "malformed", detail: parsed.detail };
    }
    const outcome = await resolveTagToken(null, viewer.id, clientEventId);
    if (outcome.result === "rate_limited") return { result: "rate_limited", retryAfterSeconds: 60 };
    if (outcome.result === "unauthorized") return { result: "unauthorized" };
    const receipt = outcome.persistedAt ? { clientEventId, persistedAt: outcome.persistedAt } : {};
    return outcome.result === "malformed"
      ? { result: "malformed", detail: parsed.detail, ...receipt }
      : { result: "unknown", ...receipt };
  }

  /*
    Hash the scanned token and resolve BY DIGEST. The plaintext is never
    stored, so this is the only way a tag can be resolved — and it means a
    leaked database yields nothing that could be written to a blank tag.

    The outcome comes back from the backend rather than being decided here, and
    the scan is recorded there in the same breath. In Supabase mode that is one
    SECURITY DEFINER function, because `scan_events` has no INSERT policy: the
    rows it writes are what grant field personnel a household's exact address,
    so nothing a device can reach may assert them. See migration 010.
  */
  const tokenHash = hashTagToken(parsed.token);
  const outcome = await resolveTagToken(parsed.token, viewer.id, clientEventId);
  const receipt =
    clientEventId && outcome.persistedAt ? { clientEventId, persistedAt: outcome.persistedAt } : {};

  // The database's own backstop budget (migration 051) answered first.
  if (outcome.result === "rate_limited") return { result: "rate_limited", retryAfterSeconds: 60 };

  if (outcome.result === "unauthorized") return { result: "unauthorized" };
  const result = outcome.result;
  if (result !== "known" && result !== "inactive" && result !== "unassigned") {
    return { result: "unknown", ...receipt };
  }
  const tag =
    result === "inactive" || result === "unassigned" ? await findTagByTokenHash(tokenHash) : null;
  return {
    ...(await projectScanIdentification({ result, petId: outcome.petId, tag }, viewer)),
    ...receipt,
  };
}

type IdentificationTag = Pick<NfcTag, "label" | "revokedReason"> & {
  status: NfcTag["status"] | null;
};

export interface ScanIdentification {
  result: "known" | "unknown" | "inactive" | "unassigned";
  petId: string | null;
  tag: IdentificationTag | null;
}

/** Project a resolver result for this viewer without recording a new scan. */
export async function projectScanIdentification(
  outcome: ScanIdentification,
  viewer: ScanViewer,
): Promise<ScanResolution> {
  switch (outcome.result) {
    case "known": {
      const pet = outcome.petId ? await getPet(outcome.petId) : null;
      return pet && !pet.archivedAt ? describeKnown(pet, viewer) : { result: "unknown" };
    }
    case "unassigned":
      return {
        result: "unassigned",
        label: outcome.tag?.label ?? null,
        awaitingVerification: outcome.tag?.status === "issued",
      };
    case "inactive":
      return { result: "inactive", detail: inactiveDetail(outcome.tag) };
    case "unknown":
      return { result: "unknown" };
  }
}

/** Why a tag that is not active does not resolve, in words staff can act on. */
function inactiveDetail(tag: IdentificationTag | null): string {
  return tag?.status === "issued"
    ? "This tag has been issued but not yet verified. It may not have been written to a collar."
    : tag?.status === "replaced"
      ? "This tag has been replaced by a newer one. Check the pet's current collar tag."
      : `This tag was deactivated. ${tag?.revokedReason ?? ""}`.trim();
}

/** Resolution by printed tag ID. See the note in `resolveScan`. */
async function resolveTagLabel(raw: string, viewer: ScanViewer): Promise<ScanResolution> {
  const parsed = parseTagLabel(raw);
  if (!parsed.ok || !parsed.label) {
    return { result: "malformed", detail: "That is not a valid tag ID." };
  }

  const tag = await findTagByLabel(parsed.label);
  if (!tag) return { result: "unknown" };

  if (!tag.petId) {
    return tag.status === "issued" || tag.status === "active"
      ? {
          result: "unassigned",
          label: tag.label ?? parsed.label,
          awaitingVerification: tag.status === "issued",
        }
      : { result: "inactive", detail: inactiveDetail(tag) };
  }

  if (tag.status !== "active") return { result: "inactive", detail: inactiveDetail(tag) };

  const pet = await getPet(tag.petId);
  if (!pet || pet.archivedAt) return { result: "unknown" };

  return describeKnown(pet, viewer);
}

/** The "known" answer, with only the fields this viewer's role may see. */
async function describeKnown(pet: Pet, viewer: ScanViewer): Promise<ScanResolution> {
  const owner = await getOwner(pet.ownerId);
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
