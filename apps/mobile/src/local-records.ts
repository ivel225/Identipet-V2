import { createContext, useContext } from "react";
import type { PetSpecies } from "@identipet/domain";
import type { ItemState, OutboxSnapshot, QueueItem } from "./outbox";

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

export interface OwnerDraft {
  kind: "owner";
  localId: string;
  name: string;
  barangayId: string | null;
  state: ItemState;
  needsAttention: boolean;
  /** Server id, once Synced. */
  entityId: string | null;
  localSavedAt: string | null;
}

export interface PetDraft {
  kind: "pet";
  localId: string;
  name: string;
  species: PetSpecies;
  breed: string | null;
  /** The household by server id, or by the local id of a household draft. */
  ownerId: string | null;
  ownerLocalId: string | null;
  ownerName: string | null;
  state: ItemState;
  needsAttention: boolean;
  entityId: string | null;
  localSavedAt: string | null;
}

export function ownerDrafts(items: QueueItem[]): OwnerDraft[] {
  return items
    .filter((i) => i.operation.entity === "owner_draft" && !i.correctedBy)
    .map((i) => {
      const op = i.operation as Extract<QueueItem["operation"], { entity: "owner_draft" }>;
      return {
        kind: "owner" as const,
        localId: op.clientOperationId,
        name: [op.payload.firstName, op.payload.middleName, op.payload.lastName]
          .filter(Boolean)
          .join(" "),
        barangayId: op.payload.barangayId || null,
        state: i.state,
        needsAttention: Boolean(i.needsAttention),
        entityId: i.state === "synced" ? (i.entityId ?? null) : null,
        localSavedAt: i.localSavedAt,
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
      return {
        kind: "pet" as const,
        localId: op.clientOperationId,
        name: op.payload.name,
        species: op.payload.species as PetSpecies,
        breed: (op.payload as { breed?: string | null }).breed || null,
        ownerId: op.payload.ownerId ?? owner?.entityId ?? null,
        ownerLocalId,
        ownerName: owner?.name ?? null,
        state: i.state,
        needsAttention: Boolean(i.needsAttention),
        entityId: i.state === "synced" ? (i.entityId ?? null) : null,
        localSavedAt: i.localSavedAt,
      };
    })
    .reverse();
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
