import { createContext, useContext } from "react";
import { CDO_BARANGAYS, formatAge, type PetSpecies } from "@identipet/domain";
import type {
  DraftEditEntry,
  EditCaptureResult,
  ItemReason,
  ItemState,
  OutboxSnapshot,
  QueueItem,
} from "./outbox";

/**
 * Owners and pets captured on this phone, as the lists show them.
 *
 * A draft is read straight from the outbox item that will create it — the
 * record and its pending operation are the same stored item — so a list can
 * never show a draft with nothing queued behind it, or the reverse.
 *
 * Until its receipt arrives a draft is named by its local id (the operation
 * id). After it, the receipt's server id is the canonical one: a list that has
 * the server's row shows that row and hides the draft; a list that has not
 * refreshed yet keeps the draft, marked Synced, and opens the server record.
 */

export interface DraftLocation {
  localId: string;
  longitude: number;
  latitude: number;
  accuracyM: number | null;
  source: "device_gps" | "manual_pin";
  state: ItemState;
}

export interface OwnerDraft {
  kind: "owner";
  localId: string;
  name: string;
  firstName: string;
  middleName: string | null;
  lastName: string;
  contactNumber: string | null;
  email: string | null;
  addressLine: string | null;
  barangayId: string | null;
  barangayName: string | null;
  location: DraftLocation | null;
  state: ItemState;
  needsAttention: boolean;
  reason: ItemReason | null;
  lastError: string | null;
  /** Server id, once Synced. */
  entityId: string | null;
  localSavedAt: string | null;
  editedAt: string | null;
  editHistory: DraftEditEntry[];
}

export interface PetDraft {
  kind: "pet";
  localId: string;
  name: string;
  species: PetSpecies;
  sex: "male" | "female" | "unknown";
  breed: string | null;
  color: string | null;
  birthDate: string | null;
  age: string;
  distinguishingMarks: string | null;
  /** The household by server id, or by the local id of a household draft. */
  ownerId: string | null;
  ownerLocalId: string | null;
  ownerName: string | null;
  state: ItemState;
  needsAttention: boolean;
  reason: ItemReason | null;
  lastError: string | null;
  entityId: string | null;
  localSavedAt: string | null;
  editedAt: string | null;
  editHistory: DraftEditEntry[];
}

function barangayNameFor(id: string | null | undefined): string | null {
  if (!id) return null;
  return CDO_BARANGAYS.find((b) => b.id === id)?.name ?? null;
}

export function ownerDrafts(items: QueueItem[]): OwnerDraft[] {
  const locationsByOwner = new Map<string, DraftLocation>();
  for (const item of items) {
    if (item.operation.entity !== "household_location" || item.correctedBy) continue;
    const op = item.operation as Extract<QueueItem["operation"], { entity: "household_location" }>;
    if (!op.ownerClientOperationId) continue;
    locationsByOwner.set(op.ownerClientOperationId, {
      localId: op.clientOperationId,
      longitude: op.payload.longitude,
      latitude: op.payload.latitude,
      accuracyM: op.payload.accuracyM,
      source: op.payload.source,
      state: item.state,
    });
  }

  return items
    .filter((i) => i.operation.entity === "owner_draft" && !i.correctedBy)
    .map((i) => {
      const op = i.operation as Extract<QueueItem["operation"], { entity: "owner_draft" }>;
      const barangayId = op.payload.barangayId || null;
      return {
        kind: "owner" as const,
        localId: op.clientOperationId,
        name: [op.payload.firstName, op.payload.middleName, op.payload.lastName]
          .filter(Boolean)
          .join(" "),
        firstName: op.payload.firstName,
        middleName: op.payload.middleName || null,
        lastName: op.payload.lastName,
        contactNumber: op.payload.contactNumber || null,
        email: op.payload.email || null,
        addressLine: op.payload.addressLine || null,
        barangayId,
        barangayName: barangayNameFor(barangayId),
        location: locationsByOwner.get(op.clientOperationId) ?? null,
        state: i.state,
        needsAttention: Boolean(i.needsAttention),
        reason: i.reason ?? null,
        lastError: i.lastError ?? null,
        entityId: i.state === "synced" ? (i.entityId ?? null) : null,
        localSavedAt: i.localSavedAt,
        editedAt: i.editedAt ?? null,
        editHistory: i.editHistory ?? [],
      };
    })
    .reverse();
}

export function petDrafts(items: QueueItem[]): PetDraft[] {
  const owners = new Map(ownerDrafts(items).map((o) => [o.localId, o]));
  return items
    .filter((i) => i.operation.entity === "pet_draft" && !i.correctedBy)
    .map((i) => {
      const op = i.operation as Extract<QueueItem["operation"], { entity: "pet_draft" }>;
      const ownerLocalId = op.ownerClientOperationId ?? null;
      const owner = ownerLocalId ? owners.get(ownerLocalId) : undefined;
      const payload = op.payload as {
        name: string;
        species: PetSpecies;
        sex?: "male" | "female" | "unknown";
        breed?: string | null;
        color?: string | null;
        birthDate?: string | null;
        distinguishingMarks?: string | null;
        ownerId?: string | null;
      };
      const birthDate = payload.birthDate || null;
      return {
        kind: "pet" as const,
        localId: op.clientOperationId,
        name: payload.name,
        species: payload.species,
        sex: payload.sex ?? "unknown",
        breed: payload.breed || null,
        color: payload.color || null,
        birthDate,
        age: formatAge(birthDate),
        distinguishingMarks: payload.distinguishingMarks || null,
        ownerId: payload.ownerId ?? owner?.entityId ?? null,
        ownerLocalId,
        ownerName: owner?.name ?? null,
        state: i.state,
        needsAttention: Boolean(i.needsAttention),
        reason: i.reason ?? null,
        lastError: i.lastError ?? null,
        entityId: i.state === "synced" ? (i.entityId ?? null) : null,
        localSavedAt: i.localSavedAt,
        editedAt: i.editedAt ?? null,
        editHistory: i.editHistory ?? [],
      };
    })
    .reverse();
}

/**
 * What a list row opens. A synced draft opens its server record; a draft still
 * waiting to sync opens from the phone by its local id. Every draft has one of
 * the two, so no row can be dead just because the server has not named it yet.
 */
export type DraftOpenTarget =
  { kind: "registered"; id: string } | { kind: "draft"; localId: string };

export function draftOpenTarget(draft: {
  localId: string;
  entityId: string | null;
}): DraftOpenTarget {
  return draft.entityId
    ? { kind: "registered", id: draft.entityId }
    : { kind: "draft", localId: draft.localId };
}

export function draftOpenId(draft: { localId: string; entityId: string | null }): string {
  const target = draftOpenTarget(draft);
  return target.kind === "registered" ? target.id : target.localId;
}

function activeIdFor(items: readonly QueueItem[], idOrLocalId: string): string {
  const byId = new Map(items.map((i) => [i.operation.clientOperationId, i]));
  let current = idOrLocalId;
  const seen = new Set<string>();
  while (!seen.has(current)) {
    seen.add(current);
    const item = byId.get(current);
    if (!item?.correctedBy) break;
    current = item.correctedBy;
  }
  return current;
}

export function findOwnerDraft(items: QueueItem[], idOrLocalId: string): OwnerDraft | undefined {
  const resolved = activeIdFor(items, idOrLocalId);
  return ownerDrafts(items).find(
    (d) => d.localId === resolved || d.localId === idOrLocalId || d.entityId === idOrLocalId,
  );
}

export function findPetDraft(items: QueueItem[], idOrLocalId: string): PetDraft | undefined {
  const resolved = activeIdFor(items, idOrLocalId);
  return petDrafts(items).find(
    (d) => d.localId === resolved || d.localId === idOrLocalId || d.entityId === idOrLocalId,
  );
}

/**
 * Open record screens named by a local id move to the server id once the
 * capture syncs. The server id still finds the draft while it is in the queue,
 * so the screen keeps showing it until the server copy loads; and once the
 * Queue clears the synced item the screen still names a record that exists.
 * Returns the same stack when nothing changed.
 */
export function retargetOpenRecords<T extends { kind: "pet" | "owner"; id: string }>(
  stack: readonly T[],
  items: QueueItem[],
): readonly T[] {
  let changed = false;
  const next = stack.map((record) => {
    const draft =
      record.kind === "owner" ? findOwnerDraft(items, record.id) : findPetDraft(items, record.id);
    if (!draft?.entityId || draft.entityId === record.id) return record;
    changed = true;
    return { ...record, id: draft.entityId };
  });
  return changed ? next : stack;
}

const UNHELD_FIELD_NAMES: Record<string, string> = {
  contactNumber: "contact number",
  email: "email",
  addressLine: "street address",
  birthDate: "birth date",
};

/** What a saved offline edit says on the record screen. */
export function describeEditResult(result: EditCaptureResult): string {
  if (result.kind === "updated_in_place") {
    return "Updated on this phone. One record will sync with the latest values.";
  }
  const queued =
    "The send completed while saving, so your changes were queued for the synced record.";
  if (result.unheldChanged.length === 0) return queued;
  const names = result.unheldChanged.map((key) => UNHELD_FIELD_NAMES[key] ?? key).join(", ");
  return `${queued} Not changed: ${names}. Change them on the record once there is a connection.`;
}

export function petsOfOwnerDraft(
  items: QueueItem[],
  ownerLocalId: string,
  ownerEntityId?: string | null,
): PetDraft[] {
  return petDrafts(items).filter(
    (p) =>
      p.ownerLocalId === ownerLocalId ||
      (ownerEntityId !== null && ownerEntityId !== undefined && p.ownerId === ownerEntityId),
  );
}

export interface RemovalCounts {
  pets: number;
  locations: number;
  photos: number;
  tagLinks: number;
}

export function removalCountsFor(
  clientOperationId: string,
  items: readonly QueueItem[],
  photos: readonly { petClientOperationId?: string; status?: string }[] = [],
  links: readonly { petClientOperationId?: string; status?: string }[] = [],
): RemovalCounts {
  const doomed = new Set([clientOperationId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const item of items) {
      const parent = (item.operation as { ownerClientOperationId?: string }).ownerClientOperationId;
      const id = item.operation.clientOperationId;
      if (parent && doomed.has(parent) && !doomed.has(id) && item.state !== "synced") {
        doomed.add(id);
        grew = true;
      }
    }
  }

  const petOpIds = new Set(
    items
      .filter(
        (i) =>
          doomed.has(i.operation.clientOperationId) &&
          i.operation.entity === "pet_draft" &&
          i.state !== "synced",
      )
      .map((i) => i.operation.clientOperationId),
  );

  return {
    pets: items.filter(
      (i) =>
        doomed.has(i.operation.clientOperationId) &&
        i.operation.entity === "pet_draft" &&
        i.operation.clientOperationId !== clientOperationId &&
        i.state !== "synced",
    ).length,
    locations: items.filter(
      (i) =>
        doomed.has(i.operation.clientOperationId) &&
        i.operation.entity === "household_location" &&
        i.operation.clientOperationId !== clientOperationId &&
        i.state !== "synced",
    ).length,
    photos: photos.filter(
      (p) =>
        p.status !== "done" &&
        typeof p.petClientOperationId === "string" &&
        petOpIds.has(p.petClientOperationId),
    ).length,
    tagLinks: links.filter(
      (l) =>
        l.status !== "done" &&
        typeof l.petClientOperationId === "string" &&
        petOpIds.has(l.petClientOperationId),
    ).length,
  };
}

export function describeRemovalWarning(counts: RemovalCounts, attempts = 0): string {
  const parts: string[] = [];
  if (counts.pets > 0) parts.push(`${counts.pets} queued pet${counts.pets === 1 ? "" : "s"}`);
  if (counts.locations > 0) {
    parts.push(`${counts.locations} household location${counts.locations === 1 ? "" : "s"}`);
  }
  if (counts.photos > 0) {
    parts.push(`${counts.photos} photograph${counts.photos === 1 ? "" : "s"}`);
  }
  if (counts.tagLinks > 0) {
    parts.push(`${counts.tagLinks} tag link${counts.tagLinks === 1 ? "" : "s"}`);
  }

  const prefix =
    attempts > 0 ? "It was sent before and the server confirmed it does not have it. " : "";
  if (parts.length === 0) {
    return `${prefix}It has not been sent. This cannot be undone.`;
  }
  return `${prefix}It has not been sent. Removing it will also remove ${parts.join(", ")}. This cannot be undone.`;
}

/** Drafts the server's rows do not already show. */
export function unshown<T extends { entityId: string | null }>(
  drafts: T[],
  serverIds: ReadonlySet<string>,
): T[] {
  return drafts.filter((d) => !d.entityId || !serverIds.has(d.entityId));
}

/** The four states, as a row says them. */
export function stateLabel(draft: { state: ItemState; needsAttention: boolean }): string {
  switch (draft.state) {
    case "synced":
      return "Synced";
    case "syncing":
      return "Syncing";
    case "failed":
      return draft.needsAttention ? "Failed — needs attention" : "Failed — will retry";
    default:
      return "Saved on this phone · Pending";
  }
}

/** The outbox, for screens that list drafts. Provided by the app shell. */
const OutboxContext = createContext<OutboxSnapshot | null>(null);
export const OutboxSnapshotProvider = OutboxContext.Provider;

export function useOutboxSnapshot(): OutboxSnapshot | null {
  return useContext(OutboxContext);
}
