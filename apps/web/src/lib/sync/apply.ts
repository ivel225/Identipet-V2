import { BARANGAYS } from "@/lib/data/fixtures";
import { newId, store } from "@/lib/data/store";
import type { ScanViewer } from "@/lib/scan/resolve";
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

export function applyOperation(
  operation: SyncOperation,
  // Retained in the signature: actor attribution lands here when the database
  // is attached and created_by has somewhere to go. Unused until then.
  _viewer: ScanViewer,
): SyncOperationOutcome {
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

    // pet_draft
    const input = operation.payload;

    /*
      Resolve the owner, which offline may not have existed when the animal was
      captured.

      `ownerClientOperationId` names the owner_draft that creates the
      household. It resolves against the operation ledger, so it works both for
      an owner_draft earlier in this same batch and for one applied days ago —
      the ledger is the same record that makes replays idempotent, so a device
      that syncs the household, loses signal, and sends the animals a week
      later still links them correctly.
    */
    const ownerId = operation.ownerClientOperationId
      ? ledger().get(operation.ownerClientOperationId)?.entityId
      : input.ownerId;

    if (!ownerId) {
      // The referenced operation has not been applied here. Retrying this
      // identical payload will not change that: either the owner_draft was
      // never sent, or it was rejected. Sending them in one batch, in capture
      // order, is what makes this work.
      return {
        clientOperationId,
        status: "rejected",
        reason:
          "The household this animal belongs to has not reached the server. Send the household registration in the same batch, before the animal.",
      };
    }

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

export function applyBatch(
  operations: SyncOperation[],
  viewer: ScanViewer,
): SyncOperationOutcome[] {
  // Sequential on purpose: a pet_draft may depend on an owner_draft applied
  // earlier in the same batch, and the device queues them in capture order.
  return operations.map((operation) => applyOperation(operation, viewer));
}
