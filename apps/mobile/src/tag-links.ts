import { sealedList } from "./sealed-list";
import { randomUUID } from "expo-crypto";
import { DEV_ROLE_HEADER, type UserRole } from "@identipet/domain";
import { serialise } from "./serial";
import { linkTagToPet, type RequestIdentity } from "./api";
import { currentLabel, offlineTag, type OfflineTag } from "./offline-tags";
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
  /** Permanent server tag ID when known (e.g. after offline registration). */
  tagId?: string;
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
  /**
   * Why the last try is being retried later. A wait the server asked for
   * (`rate_limited`) is never skipped; see `drainTagLinks` `retryNow`.
   */
  retryReason?: "rate_limited" | "signed_out" | "server";
  lastError?: string;
}

/**
 * Thrown by `enqueueTagLink` when the animal already has a link waiting.
 *
 * One tag per animal: a second link would only be refused when it syncs, and a
 * tag written to a chip for it would be left with nowhere to go. The screens
 * hide both ways to add a tag while one waits; this is the backstop for a stale
 * screen or a fast second tap. Nothing is queued.
 */
export class TagLinkWaitingError extends Error {
  constructor(readonly waitingLabel: string) {
    super(
      `This animal already has a tag waiting to link (${waitingLabel}). To use a different tag, discard that one in the Queue first.`,
    );
    this.name = "TagLinkWaitingError";
  }
}

/** The same animal: by its waiting capture, or by its register id. */
function sameAnimal(
  a: Pick<QueuedTagLink, "petClientOperationId" | "petId">,
  b: Pick<QueuedTagLink, "petClientOperationId" | "petId">,
): boolean {
  if (a.petClientOperationId && b.petClientOperationId)
    return a.petClientOperationId === b.petClientOperationId;
  if (a.petId && b.petId) return a.petId === b.petId;
  return false;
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
    tagId?: string;
    offlineTagId?: string;
    petName?: string;
  },
): Promise<void> {
  const owner = queueOwner(); // now, before the queued write; see outbox.enqueue
  const refused: { label: string | null } = { label: null };
  await mutate((items) => {
    // The same numbered tag again (a retried write): already queued, nothing to add.
    if (input.offlineTagId && items.some((item) => item.offlineTagId === input.offlineTagId)) {
      return;
    }
    // A refused (failed) link does not count: another tag may then be chosen.
    const waiting = items.find((item) => item.status === "pending" && sameAnimal(item, input));
    if (waiting) {
      refused.label = waiting.label;
      return;
    }
    items.push({ id: randomUUID(), ...input, owner, status: "pending" });
  });
  if (refused.label !== null) throw new TagLinkWaitingError(refused.label);
  notifyQueued();
}

/** Links not yet made, for the Queue screen. Done ones are dropped as they land. */
export async function tagLinks(): Promise<QueuedTagLink[]> {
  return (await read()).filter((item) => item.status !== "done");
}

/** Offline tag IDs that already have a waiting or failed pet link. */
export async function linkedOfflineTagIds(): Promise<Set<string>> {
  return new Set(
    (await tagLinks())
      .map((item) => item.offlineTagId)
      .filter((id): id is string => typeof id === "string" && id.length > 0),
  );
}

export type TagLinkWaitingState = "failed" | "waiting_tag_sync" | "waiting_tag_scan_back" | "ready";

/** Why a queued pet link for an offline-numbered tag is still waiting. */
export function tagLinkWaitingState(
  link: Pick<QueuedTagLink, "status">,
  tag?: Pick<OfflineTag, "sync" | "serverStatus">,
): TagLinkWaitingState {
  if (link.status === "failed" || tag?.sync === "failed") return "failed";
  if (!tag || tag.sync !== "registered") return "waiting_tag_sync";
  if (tag.serverStatus === "issued") return "waiting_tag_scan_back";
  return "ready";
}

/** Remove the pending link when an unused offline tag has been released. */
export async function discardTagLinkForOfflineTag(offlineTagId: string): Promise<void> {
  await mutate((items) => {
    const index = items.findIndex((item) => item.offlineTagId === offlineTagId);
    if (index !== -1) items.splice(index, 1);
  });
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

export async function linkTagByIdToPet(
  tagId: string,
  petId: string,
  options: RequestIdentity,
): Promise<
  | { kind: "linked"; label: string; message: string }
  | { kind: "refused"; message: string; status?: number }
  | { kind: "offline"; message: string }
> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 10_000);
  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...(options.accessToken
        ? { Authorization: `Bearer ${options.accessToken}` }
        : { [DEV_ROLE_HEADER]: options.role }),
    };
    const response = await fetch(
      `${options.baseUrl.replace(/\/$/, "")}/api/tags/${encodeURIComponent(tagId)}/link`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ petId }),
        signal: controller.signal,
      },
    );
    if (!response.ok) {
      let message = "That tag could not be linked.";
      if (response.status === 401) {
        message = "This phone is no longer signed in. Sign in again on the Settings tab.";
      } else {
        try {
          const body = (await response.json()) as { message?: string };
          if (body?.message) message = body.message;
        } catch {
          // Keep generic refusal when non-JSON.
        }
      }
      return { kind: "refused", message, status: response.status };
    }
    const body = (await response.json()) as { label?: string | null; message?: string };
    return {
      kind: "linked",
      label: typeof body.label === "string" ? body.label : "",
      message: String(body.message ?? "Tag linked."),
    };
  } catch {
    return { kind: "offline", message: "Could not reach the server." };
  } finally {
    clearTimeout(timeout);
  }
}

export async function drainTagLinks(
  options: RequestIdentity & {
    role: UserRole;
    resolvePetId: (clientOperationId: string) => string | undefined;
    /** Who is signed in. Only their links, and ownerless ones, are made. */
    profileId?: string | null;
    now?: number;
    /**
     * Sync now, or the server just accepted something: links waiting after a
     * lost connection or a server failure go now instead of at their retry
     * time. A wait the server asked for (429) is kept, and while any link is
     * under one, none skips its wait.
     */
    retryNow?: boolean;
  },
): Promise<void> {
  const now = options.now ?? Date.now();
  const petIdOf = (item: QueuedTagLink) =>
    item.petId ??
    (item.petClientOperationId ? options.resolvePetId(item.petClientOperationId) : undefined);
  const all = await read();
  const toldToWait = all.some(
    (item) => item.status === "pending" && isRateLimited(item) && (item.nextAttemptAt ?? 0) > now,
  );
  const candidates = all.filter(
    (item) => item.status === "pending" && sendableBy(item.owner, options) && petIdOf(item),
  );
  const due = candidates.filter((item) => (item.nextAttemptAt ?? 0) <= now);
  /* Waiting out a retry time that skipping is allowed for (see `retryNow`). */
  const skippable = toldToWait
    ? []
    : candidates.filter((item) => (item.nextAttemptAt ?? 0) > now && !isRateLimited(item));

  const queue = options.retryNow ? [...due, ...skippable] : [...due];
  let deferred = options.retryNow ? [] : skippable;
  for (let index = 0; index < queue.length; index++) {
    const outcome = await sendOne(queue[index]!);
    if (outcome === "offline") break; // try the rest next time
    // One link went through: the server is reachable, so the rest go now too.
    if (outcome === "linked" && deferred.length > 0) {
      queue.push(...deferred);
      deferred = [];
    }
  }

  // Done links have nothing left to say; keep the queue small.
  await mutate((items) => {
    const keep = items.filter((item) => item.status !== "done");
    items.length = 0;
    items.push(...keep);
  });

  async function sendOne(item: QueuedTagLink): Promise<"linked" | "offline" | "other"> {
    const petId = petIdOf(item)!;

    // A tag numbered offline: keep and link by its permanent tag ID once registered.
    let label = item.label;
    let tagId = item.tagId;
    if (item.offlineTagId) {
      const tag = await offlineTag(item.offlineTagId);
      if (!tag || tag.sync === "failed") {
        await mutate((items) => {
          const current = items.find((i) => i.id === item.id);
          if (!current) return;
          current.status = "failed";
          current.lastError = `Tag ${item.label} was not registered, so it could not be linked.`;
        });
        return "other";
      }
      if (tag.sync !== "registered" || tag.serverStatus === "issued") return "other";
      label = currentLabel(tag);
      tagId = tagId ?? tag.tagId;
      if (tagId !== item.tagId || label !== item.label) {
        await mutate((items) => {
          const current = items.find((i) => i.id === item.id);
          if (!current) return;
          if (tagId) current.tagId = tagId;
          current.label = label;
        });
      }
    }

    const result = tagId
      ? await linkTagByIdToPet(tagId, petId, options)
      : await linkTagToPet(petId, label, options);
    if (result.kind === "offline") return "offline";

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
        current.retryReason =
          result.status === 429 ? "rate_limited" : result.status === 401 ? "signed_out" : "server";
        current.lastError =
          result.status === 401
            ? "Signed out. Sign in again and this will link itself."
            : result.status === 429
              ? RATE_LIMITED_TEXT
              : result.message;
      } else {
        current.status = "failed";
        current.lastError = result.message;
      }
    });
    return result.kind === "linked" ? "linked" : "other";
  }
}

const RATE_LIMITED_TEXT = "The office is busy. This will try again shortly.";

/** A wait the server asked for. Links saved before `retryReason` say so in their text. */
function isRateLimited(item: QueuedTagLink): boolean {
  return (
    item.retryReason === "rate_limited" ||
    (item.retryReason === undefined && item.lastError === RATE_LIMITED_TEXT)
  );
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
