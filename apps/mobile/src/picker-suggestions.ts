import { useEffect, useMemo, useState } from "react";
import { SUGGESTION_LIMIT, type DeviceTaggablePet } from "@identipet/domain";
import type { CachedPet } from "./record-cache";
import type { QueueItem } from "./outbox";
import * as localRecords from "./local-records";
import { useSession } from "./use-session";

export type OfflinePetChoice = DeviceTaggablePet & {
  petClientOperationId?: string;
};

export interface OfflinePetSuggestions {
  loading: boolean;
  accessBlocked: boolean;
  poolCount: number;
  pets: OfflinePetChoice[];
}

function matchesText(query: string, ...fields: (string | null | undefined)[]): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return fields.some((field) => field?.toLowerCase().includes(needle));
}

type PetUpdater = (pet: CachedPet, items: readonly QueueItem[]) => CachedPet;
type PetSorter = (records: readonly CachedPet[]) => CachedPet[];

interface OfflinePetState {
  loading: boolean;
  accessBlocked: boolean;
  savedPets: CachedPet[];
  taggedPetIds: Set<string>;
  taggedDraftIds: Set<string>;
  applyPetUpdate: PetUpdater;
  sortPets: PetSorter;
}

const EMPTY_STATE: OfflinePetState = {
  loading: false,
  accessBlocked: false,
  savedPets: [],
  taggedPetIds: new Set(),
  taggedDraftIds: new Set(),
  applyPetUpdate: (pet) => pet,
  sortPets: (records) => [...records],
};

/**
 * Saved pets and waiting offline pet drafts ordered by registration date
 * (`createdAt`), falling back to save time (`cachedAt`), then ascending `id`.
 *
 * Keeps native storage modules out of top-level imports so unit tests that mount
 * `TagAssign` without SecureStore/AsyncStorage mocks still load cleanly.
 */
export function useOfflinePetSuggestions(
  active: boolean,
  query: string,
  baseUrl: string,
): OfflinePetSuggestions {
  const { scope, session } = useSession();
  const outbox = localRecords.useOutboxSnapshot();
  const outboxItems = outbox?.items;
  const [state, setState] = useState<OfflinePetState>(EMPTY_STATE);

  useEffect(() => {
    if (!active || !scope) {
      setState(EMPTY_STATE);
      return;
    }

    let live = true;
    const activeScope = scope;
    setState((current) => ({ ...current, loading: true }));

    void (async () => {
      try {
        const [cacheMod, registerMod, linksMod, ownerMod, savedMod] = await Promise.all([
          import("./record-cache"),
          import("./offline-register"),
          import("./tag-links"),
          import("./queue-owner"),
          import("./use-saved-records"),
        ]);
        const [saved, liveTagged, pendingLinks] = await Promise.all([
          typeof cacheMod.savedRecords === "function"
            ? cacheMod.savedRecords(activeScope, "pet")
            : Promise.resolve({
                access: {
                  allowed: false as const,
                  reason: "never_authorized" as const,
                  deadline: null,
                },
                records: [] as CachedPet[],
              }),
          typeof registerMod.activeTaggedPetIds === "function"
            ? registerMod.activeTaggedPetIds(activeScope)
            : Promise.resolve(new Set<string>()),
          typeof linksMod.tagLinks === "function"
            ? linksMod.tagLinks().catch(() => [])
            : Promise.resolve([]),
        ]);
        if (!live) return;

        const ownerBaseUrl =
          (typeof ownerMod.queueOwner === "function"
            ? ownerMod.queueOwner()?.baseUrl
            : undefined) ?? baseUrl;
        const taggedPetIds = new Set(liveTagged);
        const taggedDraftIds = new Set<string>();
        for (const link of pendingLinks) {
          if (link.status !== "pending") continue;
          if (
            typeof ownerMod.sendableBy === "function" &&
            !ownerMod.sendableBy(link.owner, {
              profileId: session?.profileId ?? null,
              baseUrl: ownerBaseUrl,
            })
          ) {
            continue;
          }
          if (link.petId) taggedPetIds.add(link.petId);
          if (link.petClientOperationId) taggedDraftIds.add(link.petClientOperationId);
        }

        setState({
          loading: false,
          accessBlocked: !saved.access.allowed,
          savedPets: saved.records,
          taggedPetIds,
          taggedDraftIds,
          applyPetUpdate:
            typeof savedMod.applyPendingChangesToPet === "function"
              ? savedMod.applyPendingChangesToPet
              : (pet) => pet,
          sortPets:
            typeof cacheMod.sortRecentSaved === "function"
              ? cacheMod.sortRecentSaved
              : (records) => [...records],
        });
      } catch {
        if (!live) return;
        setState({ ...EMPTY_STATE, loading: false });
      }
    })();

    return () => {
      live = false;
    };
  }, [active, scope, session?.profileId, baseUrl, outboxItems]);

  return useMemo(() => {
    if (!active) {
      return { loading: false, accessBlocked: false, poolCount: 0, pets: [] };
    }

    const items = outboxItems ?? [];
    const updatedSaved =
      items.length > 0 && state.savedPets.length > 0
        ? state.savedPets.map((pet) => state.applyPetUpdate(pet, items))
        : state.savedPets;
    const sortedSaved = state.sortPets(updatedSaved);

    const seenIds = new Set(sortedSaved.map((pet) => pet.id));
    const drafts =
      typeof localRecords.petDrafts === "function" && typeof localRecords.unshown === "function"
        ? localRecords
            .unshown(localRecords.petDrafts(items), seenIds)
            .filter((draft) => !draft.needsAttention)
        : [];

    const pool: OfflinePetChoice[] = [
      ...drafts.map((draft) => ({
        id: `draft:${draft.localId}`,
        petClientOperationId: draft.localId,
        name: draft.name,
        species: draft.species,
        ownerName: draft.ownerName ?? "Saved household",
        hasLiveTag: state.taggedDraftIds.has(draft.localId),
      })),
      ...sortedSaved.map((pet) => ({
        id: pet.id,
        name: pet.name,
        species: pet.species,
        ownerName: pet.ownerDisplayName || "Unknown owner",
        hasLiveTag: state.taggedPetIds.has(pet.id),
      })),
    ];

    const filtered = pool
      .filter((pet) => matchesText(query, pet.name, pet.ownerName))
      .slice(0, SUGGESTION_LIMIT);

    return {
      loading: state.loading,
      accessBlocked: state.accessBlocked,
      poolCount: pool.length,
      pets: filtered,
    };
  }, [active, outboxItems, query, state]);
}
