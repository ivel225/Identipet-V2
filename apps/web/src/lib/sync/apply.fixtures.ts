import { appendFixtureScan } from "@/lib/scan/fixture-events";
import { BARANGAYS } from "@/lib/data/fixtures";
import { newId, store } from "@/lib/data/store";
import type { ScanViewer } from "@/lib/scan/resolve";
import {
  SYNCED_LOCATION_REASON,
  canViewExactLocation,
  recordFixtureLocationAudit,
} from "@/lib/location/access";
import { can } from "@identipet/domain";
import type {
  Owner,
  Pet,
  SyncEntity,
  SyncOperation,
  SyncOperationOutcome,
  SyncReceipt,
} from "@identipet/domain";

interface LedgerEntry {
  entityId: string;
  entity: SyncEntity;
  persistedAt: string;
  profileId: string;
}

const LEDGER_KEY = Symbol.for("identipet.synledger");
type GlobalWithLedger = typeof globalThis & { [LEDGER_KEY]?: Map<string, LedgerEntry> };
const inFlight = new Map<string, Promise<SyncOperationOutcome>>();

function ledger(): Map<string, LedgerEntry> {
  const g = globalThis as GlobalWithLedger;
  g[LEDGER_KEY] ??= new Map();
  return g[LEDGER_KEY];
}

export function resetSyncLedger(): void {
  (globalThis as GlobalWithLedger)[LEDGER_KEY] = new Map();
}

function findReceipt(id: string): LedgerEntry | undefined {
  const entry = ledger().get(id);
  if (entry) return entry;
  const scan = store().scanEvents.find((event) => event.clientOperationId === id);
  if (!scan?.actorId) return undefined;
  return {
    entity: "scan_event",
    entityId: scan.id,
    persistedAt: scan.occurredAt,
    profileId: scan.actorId,
  };
}

export async function lookupReceipts(ids: string[], viewer: ScanViewer): Promise<SyncReceipt[]> {
  return ids.map((clientOperationId) => {
    const entry = findReceipt(clientOperationId.toLowerCase());
    if (!viewer.active || entry?.profileId !== viewer.id)
      return { clientOperationId, status: "not_found" };
    const { entityId, persistedAt, entity } = entry;
    return { clientOperationId, status: "applied", entityId, persistedAt, entity };
  });
}

export async function isFixtureSyncIdTaken(id: string): Promise<boolean> {
  await inFlight.get(id);
  return ledger().has(id);
}

export async function applyOperation(
  operation: SyncOperation,
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const id = operation.clientOperationId.toLowerCase();
  const previous = inFlight.get(id);
  const task = (previous ? previous.catch(() => undefined) : Promise.resolve()).then(() =>
    applyOnce({ ...operation, clientOperationId: id }, viewer),
  );
  inFlight.set(id, task);
  try {
    return { ...(await task), clientOperationId: operation.clientOperationId };
  } finally {
    if (inFlight.get(id) === task) inFlight.delete(id);
  }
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
  viewer: ScanViewer,
): string | undefined {
  if (operation.ownerClientOperationId) {
    const parent = ledger().get(operation.ownerClientOperationId.toLowerCase());
    return parent?.entity === "owner_draft" && parent.profileId === viewer.id
      ? parent.entityId
      : undefined;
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
    reasonCode: "invalid_reference",
    reason:
      "The household this belongs to has not reached the server. Send the household registration in the same batch, before anything that references it.",
  };
}

async function applyOnce(
  operation: SyncOperation,
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const { clientOperationId, entity } = operation;
  if (!viewer.active) {
    return {
      clientOperationId,
      status: "rejected",
      reasonCode: "forbidden",
      reason: "Active staff access is required.",
    };
  }

  const existing = findReceipt(clientOperationId);
  if (existing) {
    if (existing.profileId !== viewer.id || existing.entity !== entity) {
      return {
        clientOperationId,
        status: "rejected",
        reasonCode: "conflict",
        reason: "This operation ID is unavailable.",
      };
    }
    return {
      clientOperationId,
      status: "duplicate",
      entityId: existing.entityId,
      persistedAt: existing.persistedAt,
      profileId: viewer.id,
    };
  }

  const now = new Date().toISOString();

  function applied(entityId: string, persistedAt = now): SyncOperationOutcome {
    ledger().set(clientOperationId, { entityId, entity, persistedAt, profileId: viewer.id });
    return { clientOperationId, status: "applied", entityId, persistedAt, profileId: viewer.id };
  }

  if (operation.entity === "scan_event") {
    const event = appendFixtureScan({
      clientOperationId,
      actorId: viewer.id,
      petId: null,
      source: "offline_queued",
      capturedAt: new Date(operation.capturedAt).toISOString(),
      result: operation.payload.outcome === "malformed" ? "malformed" : "unresolved",
    });
    return applied(event.id, event.occurredAt);
  }

  // Phone captures are verified on save, like every record (migration 044).
  const registrationStatus = "verified" as const;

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
      return applied(owner.id);
    }

    if (operation.entity === "household_location") {
      const ownerId = resolveOwner(operation, viewer);
      if (!ownerId) return unreachableOwner(clientOperationId);

      const owner = store().owners.find((o) => o.id === ownerId && !o.archivedAt);
      if (!owner) {
        return {
          clientOperationId,
          status: "rejected",
          reasonCode: "invalid_reference",
          reason: "The household this location belongs to could not be found on the server.",
        };
      }

      // A referenced household can receive its first location from its registrant.
      // Existing coordinates require the normal exact-location entitlement.
      const directlyEntitled =
        can(viewer, "view_exact_location") || (await canViewExactLocation(ownerId, viewer));
      const eligibleFirstLocation = operation.ownerClientOperationId && !owner.hasHouseholdLocation;
      const entitled = directlyEntitled || eligibleFirstLocation;

      if (!entitled) {
        return {
          clientOperationId,
          status: "rejected",
          reasonCode: "forbidden",
          reason:
            "You can record a location for an existing household only after a valid scan of one of their animals.",
        };
      }

      const input = operation.payload;

      const hadLocation = owner.hasHouseholdLocation;
      const profile = store().profiles.find((p) => p.id === viewer.id);
      await recordFixtureLocationAudit(ownerId, hadLocation, input.source, SYNCED_LOCATION_REASON, {
        id: viewer.id,
        name: profile?.displayName ?? "Field worker",
        role: viewer.role,
      });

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

      return applied(ownerId);
    }

    // pet_draft
    const input = operation.payload;

    const ownerId = resolveOwner(operation, viewer);
    if (!ownerId) return unreachableOwner(clientOperationId);

    const owner = store().owners.find((o) => o.id === ownerId && !o.archivedAt);
    if (!owner) {
      // Permanent for this payload: the referenced owner does not exist, so
      // retrying the identical operation will never succeed.
      return {
        clientOperationId,
        status: "rejected",
        reasonCode: "invalid_reference",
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
    return applied(pet.id);
  } catch {
    // Transient. Deliberately NOT recorded in the ledger, so the device is
    // free to retry this operation and have it actually run.
    return {
      clientOperationId,
      status: "failed",
      reasonCode: "server_error",
      reason: "The operation could not be applied. It will be retried.",
    };
  }
}
