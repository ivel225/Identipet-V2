import { BARANGAYS } from "@/lib/data/fixtures";
import { newId, store } from "@/lib/data/store";
import type { ScanViewer } from "@/lib/scan/resolve";
import { canViewExactLocation } from "@/lib/location/access";
import { record, type AuditActor } from "@/lib/audit/record";
import { can } from "@identipet/domain";
import type { Owner, Pet, SyncOperation, SyncOperationOutcome } from "@identipet/domain";

/**
 * Idempotent application of queued offline operations.
 *
 * The whole point is the ledger below. Before doing any work we check whether
 * this clientOperationId has already been applied; if it has, we return the
 * ORIGINAL entityId and do nothing else. A retry is therefore indistinguishable
 * from the first attempt as far as the data is concerned.
 *
 * Why this cannot be skipped: a device on a failing network cannot tell
 * "request never arrived" from "response never came back". It must retry, and
 * it will sometimes retry something the server already committed. Without the
 * ledger, one captured household becomes two records — and nobody notices
 * until a vaccination is filed against the wrong duplicate.
 *
 * The in-memory ledger here stands in for the sync_operations table from
 * migration 003, whose UNIQUE constraint on client_operation_id enforces the
 * same rule at the database level. When Postgres is attached, the constraint
 * becomes the authority and this map goes away.
 */

interface LedgerEntry {
  entityId: string;
  appliedAt: number;
}

const LEDGER_KEY = Symbol.for("identipet.synledger");

type GlobalWithLedger = typeof globalThis & { [LEDGER_KEY]?: Map<string, LedgerEntry> };

function ledger(): Map<string, LedgerEntry> {
  const g = globalThis as GlobalWithLedger;
  g[LEDGER_KEY] ??= new Map();
  return g[LEDGER_KEY];
}

/** Test helper. Not reachable from the UI. */
export function resetSyncLedger(): void {
  (globalThis as GlobalWithLedger)[LEDGER_KEY] = new Map();
}

/**
 * The audit actor for a synced operation.
 *
 * `actorFrom` takes a session, which carries the display name. A sync request
 * carries only a ScanViewer — an id, a role and whether the account is active —
 * so the name is looked up here rather than left blank in the trail.
 */
function actorFor(viewer: ScanViewer): AuditActor | null {
  const profile = store().profiles.find((p) => p.id === viewer.id);
  if (!profile) return null;
  return { id: profile.id, name: profile.displayName, role: viewer.role };
}

/**
 * The owner an operation refers to, by whichever of the two routes it used.
 *
 * `ownerClientOperationId` resolves against the ledger, which is the same
 * record that makes replays idempotent — so it works for an owner_draft
 * earlier in this batch and for one applied days ago.
 */
function resolveOwner(
  operation: Extract<SyncOperation, { entity: "pet_draft" | "household_location" }>,
): string | undefined {
  if (operation.ownerClientOperationId) {
    return ledger().get(operation.ownerClientOperationId)?.entityId;
  }
  return operation.entity === "pet_draft" ? operation.payload.ownerId : operation.ownerId;
}

/**
 * Rejection for a reference the server cannot resolve.
 *
 * Permanent for this payload: either the owner_draft was never sent or it was
 * rejected, and retrying an identical operation will not change that. The
 * message says what to do, because the person reading it is holding a phone in
 * a barangay rather than a debugger.
 */
function unreachableOwner(clientOperationId: string): SyncOperationOutcome {
  return {
    clientOperationId,
    status: "rejected",
    reason:
      "The household this belongs to has not reached the server. Send the household registration in the same batch, before anything that references it.",
  };
}

export async function applyOperation(
  operation: SyncOperation,
  // Retained in the signature: actor attribution lands here when the database
  // is attached and created_by has somewhere to go. Unused until then.
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const { clientOperationId } = operation;

  // ---- The idempotency check. Everything depends on this happening first. ----
  const existing = ledger().get(clientOperationId);
  if (existing) {
    return { clientOperationId, status: "duplicate", entityId: existing.entityId };
  }

  const now = new Date().toISOString();

  // Field captures are drafts. Someone with the amend capability reviews them
  // before they become verified records — a queued phone submission must never
  // be able to skip that step.
  const registrationStatus = "draft" as const;

  try {
    if (operation.entity === "owner_draft") {
      const input = operation.payload;
      const barangay = BARANGAYS.find((b) => b.id === input.barangayId) ?? null;
      const fullName = [input.firstName, input.middleName, input.lastName]
        .filter((part): part is string => Boolean(part))
        .join(" ");

      const owner: Owner = {
        id: newId(),
        firstName: input.firstName,
        middleName: input.middleName,
        lastName: input.lastName,
        fullName,
        contactNumber: input.contactNumber,
        email: input.email,
        addressLine: input.addressLine,
        barangayId: input.barangayId,
        barangayName: barangay?.name ?? null,
        hasHouseholdLocation: false,
        locationSource: null,
        locationVerifiedAt: null,
        registrationStatus,
        createdAt: now,
        updatedAt: now,
        version: 1,
        archivedAt: null,
        archiveReason: null,
      };

      store().owners.push(owner);
      ledger().set(clientOperationId, { entityId: owner.id, appliedAt: Date.now() });

      return { clientOperationId, status: "applied", entityId: owner.id };
    }

    if (operation.entity === "household_location") {
      const ownerId = resolveOwner(operation);
      if (!ownerId) return unreachableOwner(clientOperationId);

      const owner = store().owners.find((o) => o.id === ownerId && !o.archivedAt);
      if (!owner) {
        return {
          clientOperationId,
          status: "rejected",
          reason: "The household this location belongs to could not be found on the server.",
        };
      }

      /*
        Who may record a household's coordinates.

        The web action requires either the capability or exact-location access
        earned by scanning one of that household's animals. That rule cannot
        apply to a household being REGISTERED in the field: it has no animals
        yet, so there is nothing to scan, and the person recording the point is
        standing at the door having just created the record.

        So: a location attached to a household this same device created is
        allowed on that basis. A location attached to an EXISTING household
        goes through the same gate as the web action, because that is someone
        adding a point to a record they did not make.
      */
      const registeredHere = Boolean(operation.ownerClientOperationId);
      /*
        AWAITED. Without it this reads `if (aPromise)`, which is always true —
        so every caller was entitled, and field personnel could attach a point
        to any household in the register.

        TypeScript cannot see it: a Promise is a perfectly good truthy value
        and a condition accepts any type. This was introduced by making
        canViewExactLocation async and was caught by api-sync.spec, not by the
        compiler. It is the same hazard as the 23 unawaited audit writes, with
        a worse blast radius — that one lost records, this one granted access.
      */
      const entitled =
        registeredHere ||
        can(viewer, "view_exact_location") ||
        (await canViewExactLocation(ownerId, {
          id: viewer.id,
          role: viewer.role,
          active: viewer.active,
        }));

      if (!entitled) {
        return {
          clientOperationId,
          status: "rejected",
          reason:
            "You can record a location for an existing household only after a valid scan of one of their animals.",
        };
      }

      const input = operation.payload;

      store().householdLocations.set(ownerId, {
        longitude: input.longitude,
        latitude: input.latitude,
        accuracyM: input.accuracyM,
        source: input.source,
        // Consent is recorded at the moment it was given, in the field, not
        // when the queue happened to drain.
        consentAt: new Date(operation.capturedAt).toISOString(),
        // Capturing is not verifying. Someone with the capability confirms the
        // point separately.
        verifiedAt: null,
      });

      owner.hasHouseholdLocation = true;
      owner.locationSource = input.source;
      owner.locationVerifiedAt = null;
      owner.updatedAt = now;
      owner.version += 1;

      // The coordinates themselves never reach the audit trail: view_audit_log
      // is a weaker bar than view_exact_location, so logging the values would
      // route round the gate that protects them.
      await record({
        actor: actorFor(viewer),
        action: "location.captured",
        entityTable: "owners",
        entityId: ownerId,
        reason: "Captured in the field and synced from a device.",
        changes: [{ field: "householdLocation", before: null, after: "recorded" }],
      });

      ledger().set(clientOperationId, { entityId: ownerId, appliedAt: Date.now() });
      return { clientOperationId, status: "applied", entityId: ownerId };
    }

    // pet_draft
    const input = operation.payload;

    const ownerId = resolveOwner(operation);
    if (!ownerId) return unreachableOwner(clientOperationId);

    const owner = store().owners.find((o) => o.id === ownerId && !o.archivedAt);
    if (!owner) {
      // Permanent for this payload: the referenced owner does not exist, so
      // retrying the identical operation will never succeed.
      return {
        clientOperationId,
        status: "rejected",
        reason: "The owner this pet belongs to could not be found on the server.",
      };
    }

    const pet: Pet = {
      id: newId(),
      ownerId,
      name: input.name,
      species: input.species,
      breed: input.breed,
      sex: input.sex,
      color: input.color,
      birthDate: input.birthDate,
      distinguishingMarks: input.distinguishingMarks,
      photoPath: null,
      registrationStatus,
      createdAt: now,
      updatedAt: now,
      version: 1,
      archivedAt: null,
      archiveReason: null,
    };

    store().pets.push(pet);
    ledger().set(clientOperationId, { entityId: pet.id, appliedAt: Date.now() });

    return { clientOperationId, status: "applied", entityId: pet.id };
  } catch {
    // Transient. Deliberately NOT recorded in the ledger, so the device is
    // free to retry this operation and have it actually run.
    return {
      clientOperationId,
      status: "failed",
      reason: "The operation could not be applied. It will be retried.",
    };
  }
}

export async function applyBatch(
  operations: SyncOperation[],
  viewer: ScanViewer,
): Promise<SyncOperationOutcome[]> {
  /*
    Sequential on purpose, and now sequential in a second sense.

    A pet_draft may depend on an owner_draft applied earlier in the same batch,
    and the device queues them in capture order — so the operations cannot be
    reordered. They also cannot be run concurrently: recording an audit entry
    is now awaited, and `Promise.all` over these would interleave the
    dependency resolution with entries for operations that had not landed yet.
    A for-of keeps both guarantees.
  */
  const outcomes: SyncOperationOutcome[] = [];
  for (const operation of operations) {
    outcomes.push(await applyOperation(operation, viewer));
  }
  return outcomes;
}
