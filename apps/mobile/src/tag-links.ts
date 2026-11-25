import { sealedList } from "./sealed-list";
import { randomUUID } from "expo-crypto";
import type { UserRole } from "@identipet/domain";
import { serialise } from "./serial";
import { linkTagToPet, type RequestIdentity } from "./api";
import { currentLabel, offlineTag } from "./offline-tags";
import { queueOwner, sendableBy, type QueueOwner } from "./queue-owner";
import { notifyQueued } from "./queue-events";

/**
 * Collar tags chosen while registering an animal on the phone.
 *
 * The console's Register a pet form lets staff with `manage_tags` pick a tag
 * from storage, and links it as the animal is created. On the phone the animal
 * is queued — it has no server id until the queue drains, possibly hours
 * later — so the link waits here, keyed to the operation that creates the
 * animal, exactly as a queued photograph does. Once that operation has been
 * applied, the link is made through the same route the record's "Link a tag
 * by ID" uses, with the same refusals.
 *
 * An animal ALREADY in the register can be linked the same way while offline:
 * the link is queued with its server id (`petId`) instead of an operation id,
 * from its saved record, and made when the phone is back — through the same
 * route, so the server still decides whether the animal can take a tag (still
 * registered, no live tag) and whether the tag is free. Another officer may
 * have tagged the animal meanwhile; that refusal is shown, not hidden.
 *
 * A refusal is final, not retried: a tag linked elsewhere in the meantime, or
 * one never scanned back, will not become linkable by asking again. It stays
 * listed in the Queue, saying why, until somebody discards it.
 */

const STORAGE_KEY = "identipet.taglinks.v1";

export interface QueuedTagLink {
  id: string;
  /** The pet_draft operation that creates the animal — for an animal captured here. */
  petClientOperationId?: string;
  /** The animal's server id — for an animal already in the register. */
  petId?: string;
  /** For the Queue: which animal, as it was named when the link was chosen. */
  petName?: string;
  /** The tag's printed ID, as chosen. */
  label: string;
  /**
   * Set when the tag was numbered on this phone offline (offline-tags.ts). Its
   * ID is not settled until it syncs — another phone may have taken it first
   * — so the link waits for that, and uses the ID it was registered under.
   */
  offlineTagId?: string;
  /** Who chose it; only linked while they are signed in. See queue-owner.ts. */
  owner?: QueueOwner;
  status: "pending" | "failed" | "done";
  attempts?: number;
  nextAttemptAt?: number;
  lastError?: string;
}

/*
  Sealed on the device (sealed-list.ts): moved out of the plain
  `${STORAGE_KEY}` list on first read.
*/
const sealed = sealedList<QueuedTagLink>("taglinks.v2", STORAGE_KEY);

async function read(): Promise<QueuedTagLink[]> {
  try {
    return await sealed.read();
  } catch {
    // A queue that will not open must not brick capture. The vault keeps its bytes.
    return [];
  }
}

async function write(items: QueuedTagLink[]): Promise<void> {
  await sealed.write(items);
}

const mutate = serialise(read, write);

export async function enqueueTagLink(
  input: (
    | { petClientOperationId: string; petId?: undefined }
    | { petId: string; petClientOperationId?: undefined }
  ) & {
    label: string;
    offlineTagId?: string;
    petName?: string;
  },
): Promise<void> {
  const owner = queueOwner(); // now, before the queued write; see outbox.enqueue
  await mutate((items) => {
    items.push({ id: randomUUID(), ...input, owner, status: "pending" });
  });
  notifyQueued();
}

/** Links not yet made, for the Queue screen. Done ones are dropped as they land. */
export async function tagLinks(): Promise<QueuedTagLink[]> {
  return (await read()).filter((item) => item.status !== "done");
}

/** Operations a waiting link still needs the server id of. See `clearCompleted`. */
export async function referencedTagLinkOperations(): Promise<Set<string>> {
  return new Set(
    (await tagLinks())
      .map((item) => item.petClientOperationId)
      .filter((id): id is string => typeof id === "string"),
  );
}

/** Drop one link, by the person's choice. */
export async function discardTagLink(id: string): Promise<void> {
  await mutate((items) => {
    const keep = items.filter((item) => item.id !== id);
    items.length = 0;
    items.push(...keep);
  });
}

/** Drop the links of animals whose capture was discarded. */
export async function discardTagLinksFor(petOperationIds: readonly string[]): Promise<void> {
  if (petOperationIds.length === 0) return;
  const doomed = new Set(petOperationIds);
  await mutate((items) => {
    const keep = items.filter(
      (item) => !item.petClientOperationId || !doomed.has(item.petClientOperationId),
    );
    items.length = 0;
    items.push(...keep);
  });
}

/**
 * Make every link whose animal now has a server id.
 *
 * Reads, releases, links, then records each outcome by id — the queue's own
 * rule, so a capture made meanwhile is never lost.
 */
/** HTTP codes that mean "try again later" rather than a permanent validation/business refusal. */
const RETRYABLE_TAG_LINK_STATUSES = new Set([401, 408, 425, 429]);

export function isRetryableTagLinkError(status?: number): boolean {
  return status !== undefined && (RETRYABLE_TAG_LINK_STATUSES.has(status) || status >= 500);
}

export function tagLinkBackoffMs(attempts: number): number {
  return Math.min(2 ** Math.max(1, attempts) * 1000, 5 * 60_000);
}

export async function drainTagLinks(
  options: RequestIdentity & {
    role: UserRole;
    resolvePetId: (clientOperationId: string) => string | undefined;
    /** Who is signed in. Only their links, and ownerless ones, are made. */
    profileId?: string | null;
    now?: number;
  },
): Promise<void> {
  const now = options.now ?? Date.now();
  const petIdOf = (item: QueuedTagLink) =>
    item.petId ??
    (item.petClientOperationId ? options.resolvePetId(item.petClientOperationId) : undefined);
  const ready = (await read()).filter(
    (item) =>
      item.status === "pending" &&
      (item.nextAttemptAt ?? 0) <= now &&
      sendableBy(item.owner, options) &&
      petIdOf(item),
  );

  for (const item of ready) {
    const petId = petIdOf(item)!;

    // A tag numbered offline: link it by the ID it was registered under.
    let label = item.label;
    if (item.offlineTagId) {
      const tag = await offlineTag(item.offlineTagId);
      if (!tag || tag.sync === "failed") {
        await mutate((items) => {
          const current = items.find((i) => i.id === item.id);
          if (!current) return;
          current.status = "failed";
          current.lastError = `Tag ${item.label} was not registered, so it could not be linked.`;
        });
        continue;
      }
      if (tag.sync !== "registered") continue; // not synced yet; next time
      label = currentLabel(tag);
    }

    const result = await linkTagToPet(petId, label, options);
    if (result.kind === "offline") return; // try the rest next time

    await mutate((items) => {
      const current = items.find((i) => i.id === item.id);
      if (!current) return;
      if (result.kind === "linked") {
        current.status = "done";
      } else if (isRetryableTagLinkError(result.status)) {
        const attempts = (current.attempts ?? 0) + 1;
        current.status = "pending";
        current.attempts = attempts;
        current.nextAttemptAt = now + tagLinkBackoffMs(attempts);
        current.lastError =
          result.status === 401
            ? "Signed out. Sign in again and this will link itself."
            : result.status === 429
              ? "The office is busy. This will try again shortly."
              : result.message;
      } else {
        current.status = "failed";
        current.lastError = result.message;
      }
    });
  }

  // Done links have nothing left to say; keep the queue small.
  await mutate((items) => {
    const keep = items.filter((item) => item.status !== "done");
    items.length = 0;
    items.push(...keep);
  });
}

/** Move waiting tag links from a refused animal capture to its correction. See photos.ts. */
export async function retargetTagLinksFor(
  fromPetOperation: string,
  toPetOperation: string,
): Promise<void> {
  await mutate((items) => {
    for (const item of items) {
      if (item.status !== "done" && item.petClientOperationId === fromPetOperation) {
        item.petClientOperationId = toPetOperation;
      }
    }
  });
}
