import { useEffect, useMemo, useState } from "react";
import { CDO_BARANGAYS, type DeviceOwnerDetail, type DevicePetDetail } from "@identipet/domain";
import { savedRecords, type CachedOwner, type CachedPet, type RecordKind } from "./record-cache";
import type { OfflineAccess } from "./scope";
import { useSession } from "./use-session";
import type { QueueItem } from "./outbox";
import { useOutboxSnapshot } from "./local-records";

export interface SavedState<T> {
  /** Whether offline access is allowed at all, and until when. */
  access: OfflineAccess | null;
  records: T[];
  /** Oldest and newest refresh among the copies, epoch ms. */
  oldest: number | null;
  newest: number | null;
}

function pendingOwnerUpdates(id: string, items: readonly QueueItem[]) {
  return items.filter(
    (i) =>
      i.operation.entity === "owner_update" &&
      i.operation.ownerId === id &&
      i.state !== "synced" &&
      !i.correctedBy &&
      !(i.state === "failed" && i.needsAttention),
  );
}

function pendingPetUpdates(id: string, items: readonly QueueItem[]) {
  return items.filter(
    (i) =>
      i.operation.entity === "pet_update" &&
      i.operation.petId === id &&
      i.state !== "synced" &&
      !i.correctedBy &&
      !(i.state === "failed" && i.needsAttention),
  );
}

export function applyPendingChangesToOwner(
  owner: CachedOwner,
  items: readonly QueueItem[],
): CachedOwner {
  const updates = pendingOwnerUpdates(owner.id, items);
  if (updates.length === 0) return owner;
  let next = { ...owner };
  for (const item of updates) {
    const patch = (item.operation as Extract<QueueItem["operation"], { entity: "owner_update" }>)
      .payload;
    if (patch.firstName !== undefined) next.firstName = patch.firstName;
    if (patch.middleName !== undefined) next.middleName = patch.middleName;
    if (patch.lastName !== undefined) next.lastName = patch.lastName;
    if (patch.barangayId !== undefined) {
      next.barangayId = patch.barangayId;
      next.barangayName =
        patch.barangayId === null
          ? null
          : (CDO_BARANGAYS.find((b) => b.id === patch.barangayId)?.name ?? next.barangayName);
    }
    const rebuilt = [next.firstName, next.middleName, next.lastName].filter(Boolean).join(" ");
    if (rebuilt) next.displayName = rebuilt;
  }
  return next;
}

export function applyPendingChangesToPet(pet: CachedPet, items: readonly QueueItem[]): CachedPet {
  const updates = pendingPetUpdates(pet.id, items);
  if (updates.length === 0) return pet;
  let next = { ...pet };
  for (const item of updates) {
    const patch = (item.operation as Extract<QueueItem["operation"], { entity: "pet_update" }>)
      .payload;
    if (patch.name !== undefined) next.name = patch.name;
    if (patch.species !== undefined) next.species = patch.species;
    if (patch.sex !== undefined) next.sex = patch.sex;
    if (patch.breed !== undefined) next.breed = patch.breed;
    if (patch.color !== undefined) next.color = patch.color;
    if (patch.distinguishingMarks !== undefined) next.markings = patch.distinguishingMarks;
  }
  return next;
}

export function applyPendingChangesToOwnerDetail(
  record: DeviceOwnerDetail,
  items: readonly QueueItem[],
): DeviceOwnerDetail {
  const updates = pendingOwnerUpdates(record.id, items);
  if (updates.length === 0) return record;
  let next = { ...record };
  for (const item of updates) {
    const patch = (item.operation as Extract<QueueItem["operation"], { entity: "owner_update" }>)
      .payload;
    if (patch.firstName !== undefined) next.firstName = patch.firstName;
    if (patch.middleName !== undefined) next.middleName = patch.middleName;
    if (patch.lastName !== undefined) next.lastName = patch.lastName;
    if (patch.barangayId !== undefined) {
      next.barangayId = patch.barangayId;
      next.barangayName =
        patch.barangayId === null
          ? null
          : (CDO_BARANGAYS.find((b) => b.id === patch.barangayId)?.name ?? next.barangayName);
    }
    const rebuilt = [next.firstName, next.middleName, next.lastName].filter(Boolean).join(" ");
    if (rebuilt) next.name = rebuilt;
  }
  return next;
}

export function applyPendingChangesToPetDetail(
  record: DevicePetDetail,
  items: readonly QueueItem[],
): DevicePetDetail {
  const updates = pendingPetUpdates(record.id, items);
  if (updates.length === 0) return record;
  let next = { ...record };
  for (const item of updates) {
    const patch = (item.operation as Extract<QueueItem["operation"], { entity: "pet_update" }>)
      .payload;
    if (patch.name !== undefined) next.name = patch.name;
    if (patch.species !== undefined) next.species = patch.species;
    if (patch.sex !== undefined) next.sex = patch.sex;
    if (patch.breed !== undefined) next.breed = patch.breed;
    if (patch.color !== undefined) next.color = patch.color;
    if (patch.distinguishingMarks !== undefined) next.markings = patch.distinguishingMarks;
  }
  return next;
}

/**
 * This phone's saved copies of one kind, for the signed-in account and server,
 * read only while `active` (the lists turn it on when the register cannot be
 * reached). Reading saved copies sends nothing and queues nothing.
 */
export function useSavedRecords<K extends RecordKind>(
  kind: K,
  active: boolean,
): SavedState<K extends "owner" ? CachedOwner : CachedPet> {
  type T = K extends "owner" ? CachedOwner : CachedPet;
  const { scope } = useSession();
  const outbox = useOutboxSnapshot();
  const [state, setState] = useState<SavedState<T>>({
    access: null,
    records: [],
    oldest: null,
    newest: null,
  });

  useEffect(() => {
    if (!active || !scope) {
      setState({ access: null, records: [], oldest: null, newest: null });
      return;
    }
    let live = true;
    void savedRecords(scope, kind).then((saved) => {
      if (!live) return;
      const records = saved.records as T[];
      const times = records.map((r) => r.cachedAt);
      setState({
        access: saved.access,
        records,
        oldest: times.length ? Math.min(...times) : null,
        newest: times.length ? Math.max(...times) : null,
      });
    });
    return () => {
      live = false;
    };
  }, [kind, active, scope]);

  const records = useMemo(() => {
    const items = outbox?.items ?? [];
    if (items.length === 0 || state.records.length === 0) return state.records;
    return state.records.map((r) =>
      r.kind === "owner"
        ? (applyPendingChangesToOwner(r, items) as T)
        : (applyPendingChangesToPet(r, items) as T),
    );
  }, [outbox?.items, state.records]);

  return useMemo(() => ({ ...state, records }), [state, records]);
}

/** A plain, case-blind "contains", for filtering saved copies on the phone. */
export function mentions(query: string, ...fields: (string | null | undefined)[]): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

export { ago } from "./field-access-copy";
