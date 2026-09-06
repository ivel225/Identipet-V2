import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomUUID } from "expo-crypto";
import {
  SYNC_PATH,
  isTerminal,
  retryDelayMs,
  type SyncOperation,
  type SyncOperationOutcome,
  type UserRole,
} from "@identipet/domain";
import { identityHeaders } from "./api";

/**
 * The offline outbox.
 *
 * Field staff capture registrations with no signal. Every capture is written
 * to durable storage FIRST, then sent when the network allows. The device is
 * the source of truth until the server confirms.
 *
 * Two rules this file exists to enforce:
 *
 *   1. `clientOperationId` is generated ONCE, at capture time, and never
 *      regenerated. Every retry of that capture carries the same id, which is
 *      what lets the server recognise a replay and refuse to create a second
 *      record. Regenerating it on retry would defeat the entire mechanism.
 *
 *   2. An item is only removed from the queue on a TERMINAL outcome. A network
 *      failure leaves it queued; it is never silently dropped, because a
 *      dropped capture is a household that was visited and then lost.
 */

const STORAGE_KEY = "identipet.outbox.v1";

export type QueueItemStatus = "pending" | "failed" | "rejected" | "done";

export interface QueueItem {
  operation: SyncOperation;
  status: QueueItemStatus;
  attempts: number;
  /** Earliest time this may be retried, from the shared backoff schedule. */
  nextAttemptAt: number;
  lastError?: string;
  /** Server id, once accepted. */
  entityId?: string;
}

export interface OutboxSnapshot {
  items: QueueItem[];
  pending: number;
  failed: number;
  rejected: number;
}

// ---------------------------------------------------------------------------
// Persistence
// ---------------------------------------------------------------------------

async function read(): Promise<QueueItem[]> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as QueueItem[]) : [];
  } catch {
    // Corrupt storage must not brick the app. Start clean rather than crash on
    // launch — but note this loses queued captures, so it is worth surfacing
    // if it ever happens in the field.
    return [];
  }
}

async function write(items: QueueItem[]): Promise<void> {
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(items));
}

/**
 * The tail of every queued mutation. See `mutate`.
 *
 * Module scope, because the queue is one thing in one AsyncStorage key and
 * there is exactly one of it per app.
 */
let tail: Promise<unknown> = Promise.resolve();

/**
 * Read the queue, change it, write it back — with nothing else in between.
 *
 * Every mutation here is read-modify-write across an `await`, and AsyncStorage
 * has no compare-and-swap: the last writer wins with whatever list it happened
 * to be holding. Two of these interleaving means one of them writes a snapshot
 * taken before the other's change, and that change is gone. No error, no
 * retry, nothing in the queue to show it was ever there.
 *
 * That is not hypothetical here. `useOutbox` drains on reconnect, on return to
 * foreground, and **every fifteen seconds** for as long as the app is open and
 * online, while the person holding the phone carries on capturing. The drain
 * used to hold its list across the POST and write it back afterwards, so any
 * household or animal recorded during that request — up to a fifteen-second
 * timeout on a municipal connection — was erased by the drain that finished
 * after it. A capture that reached durable storage and then vanished is the
 * one failure this whole module exists to prevent.
 *
 * Serialised rather than merged because a merge needs a rule for every field,
 * and the rule would have to be re-derived each time somebody adds one. A
 * queue of short critical sections needs no such rule.
 *
 * The lock is NEVER held across the network. `drain` reads, releases, POSTs,
 * and comes back through here to apply the answers — so a capture at a
 * doorstep never waits on a request to a server that may not answer for
 * fifteen seconds. That ordering is the whole design: durable first, network
 * second.
 */
async function mutate<T>(change: (items: QueueItem[]) => T): Promise<T> {
  const run = tail.then(async () => {
    const items = await read();
    const result = change(items);
    await write(items);
    return result;
  });

  /*
    The tail must never carry a rejection, or one failed mutation refuses every
    later one for the life of the process — a queue that stops accepting
    captures because a write failed once. Callers still see their own error;
    this only stops it becoming everybody's.
  */
  tail = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
}

export async function snapshot(): Promise<OutboxSnapshot> {
  const items = await read();
  return {
    items,
    pending: items.filter((i) => i.status === "pending").length,
    failed: items.filter((i) => i.status === "failed").length,
    rejected: items.filter((i) => i.status === "rejected").length,
  };
}

/**
 * The server id a queued operation was given, once it has been applied.
 *
 * Photographs queue against a pet_draft's clientOperationId, because the animal
 * has no server id at the moment the picture is taken. This is how that
 * reference is resolved when the queue finally drains.
 *
 * Returns undefined while the operation is still pending — which is not an
 * error, just not its turn yet.
 */
export async function appliedEntityIds(): Promise<Map<string, string>> {
  const items = await read();
  const map = new Map<string, string>();
  for (const item of items) {
    if (item.entityId) map.set(item.operation.clientOperationId, item.entityId);
  }
  return map;
}

/**
 * Drop finished items from the queue.
 *
 * `keepReferenced` holds the clientOperationIds that something else still
 * needs. A queued photograph is keyed to its pet_draft's operation id and
 * resolves the server id from this queue, so clearing that entry before the
 * photograph uploads would orphan the picture with no way to say which animal
 * it belongs to.
 *
 * The argument is REQUIRED, and that is the point. It defaulted to an empty
 * set, which is precisely the value that orphans everything — so the one way
 * to misuse this function was to call it the shortest way, and the safeguard
 * was opt-in. Nothing in production got it wrong; `referencedPetOperations()`
 * is passed at the only call site. Requiring it means the next caller cannot
 * get it wrong by omission, which is the only way this was ever going to go
 * wrong. Pass an explicit `new Set()` to mean "nothing is referenced".
 */
export async function clearCompleted(keepReferenced: ReadonlySet<string>): Promise<void> {
  await mutate((items) => {
    const keep = items.filter(
      (i) => i.status !== "done" || keepReferenced.has(i.operation.clientOperationId),
    );
    // Emptied in place: `mutate` writes the array it handed out, so replacing
    // the binding would write the original list and drop nothing.
    items.length = 0;
    items.push(...keep);
  });
}

/** Removes everything. Used on sign-out and device revocation. */
export async function purge(): Promise<void> {
  await AsyncStorage.removeItem(STORAGE_KEY);
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

type CapturePayload =
  | { entity: "owner_draft"; payload: Extract<SyncOperation, { entity: "owner_draft" }>["payload"] }
  | {
      entity: "pet_draft";
      /*
        The operation that creates this animal's household, when that household
        was captured offline and has no server id yet. The server resolves it
        against the operation ledger. Omit it for an animal being added to a
        household that already exists, and give payload.ownerId instead — the
        contract refuses both or neither.
      */
      ownerClientOperationId?: string;
      payload: Extract<SyncOperation, { entity: "pet_draft" }>["payload"];
    }
  | {
      entity: "household_location";
      /* Same two routes as pet_draft. See the note above. */
      ownerId?: string;
      ownerClientOperationId?: string;
      payload: Extract<SyncOperation, { entity: "household_location" }>["payload"];
    };

/**
 * Records a capture and returns its operation id.
 *
 * The id is minted here, once. Callers must not create their own.
 */
export async function enqueue(capture: CapturePayload): Promise<string> {
  const clientOperationId = randomUUID();

  const operation = {
    clientOperationId,
    capturedAt: Date.now(),
    ...capture,
  } as SyncOperation;

  await mutate((items) => {
    items.push({ operation, status: "pending", attempts: 0, nextAttemptAt: 0 });
  });

  return clientOperationId;
}

// ---------------------------------------------------------------------------
// Drain
// ---------------------------------------------------------------------------

export interface DrainResult {
  attempted: number;
  applied: number;
  duplicate: number;
  rejected: number;
  failed: number;
  /** True when the device could not reach the server at all. */
  offline: boolean;
}

const EMPTY_DRAIN: DrainResult = {
  attempted: 0,
  applied: 0,
  duplicate: 0,
  rejected: 0,
  failed: 0,
  offline: false,
};

/** Server batch limit, mirroring syncRequestSchema. */
const MAX_BATCH = 50;

export async function drain(options: {
  baseUrl: string;
  role: UserRole;
  timeoutMs?: number;
  /** Real credential when signed in; the dev role header is used otherwise. */
  accessToken?: string | null;
}): Promise<DrainResult> {
  const items = await read();
  const now = Date.now();

  // Only pending items whose backoff has elapsed. Order is capture order, so a
  // pet queued after its owner is sent after it.
  const due = items
    .filter((i) => (i.status === "pending" || i.status === "failed") && i.nextAttemptAt <= now)
    .slice(0, MAX_BATCH);

  if (due.length === 0) return EMPTY_DRAIN;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);

  let outcomes: SyncOperationOutcome[];

  try {
    const response = await fetch(`${options.baseUrl.replace(/\/$/, "")}${SYNC_PATH}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...identityHeaders(options),
      },
      body: JSON.stringify({ operations: due.map((i) => i.operation) }),
      signal: controller.signal,
    });

    if (!response.ok) {
      // The server answered but refused the batch — treat as transient for the
      // whole batch and back off. Nothing is dropped.
      await backOffAll(due, `Server responded ${response.status}.`);
      return { ...EMPTY_DRAIN, attempted: due.length, failed: due.length };
    }

    outcomes = ((await response.json()) as { outcomes: SyncOperationOutcome[] }).outcomes;
  } catch {
    await backOffAll(due, "Could not reach the server.");
    return { ...EMPTY_DRAIN, attempted: due.length, failed: due.length, offline: true };
  } finally {
    clearTimeout(timeout);
  }

  const result: DrainResult = { ...EMPTY_DRAIN, attempted: due.length };
  const byId = new Map(outcomes.map((o) => [o.clientOperationId, o]));

  /*
    Applied to the queue AS IT IS NOW, not to the list read before the POST.

    Anything captured while that request was in flight is in this list and has
    no outcome, so it is passed over untouched — which is the entire fix. The
    old code wrote back its pre-request snapshot and took the new capture with
    it.

    Matching by clientOperationId rather than by position is what makes that
    safe: the list may have grown, shrunk, or been reordered since.
  */
  await mutate((current) => {
    for (const item of current) {
      const outcome = byId.get(item.operation.clientOperationId);
      if (!outcome) continue;

      item.attempts += 1;

      if (isTerminal(outcome)) {
        if (outcome.status === "rejected") {
          // Permanent for this payload. Stop retrying and surface it, rather
          // than looping forever on something that can never succeed.
          item.status = "rejected";
          item.lastError = outcome.reason;
          result.rejected += 1;
        } else {
          // applied or duplicate — both mean the server holds the record.
          item.status = "done";
          item.entityId = outcome.entityId;
          delete item.lastError;
          if (outcome.status === "applied") result.applied += 1;
          else result.duplicate += 1;
        }
      } else {
        item.status = "failed";
        item.lastError = outcome.reason;
        item.nextAttemptAt = Date.now() + retryDelayMs(item.attempts, outcome.clientOperationId);
        result.failed += 1;
      }
    }
  });

  return result;
}

/**
 * Back the whole attempted batch off, without touching anything else.
 *
 * Takes the DUE items only, and re-reads the queue through `mutate`, for the
 * same reason the success path does: the failing request was in flight for as
 * long as fifteen seconds, and whatever was captured during it must survive a
 * failure exactly as it survives a success.
 */
async function backOffAll(due: QueueItem[], reason: string): Promise<void> {
  const dueIds = new Set(due.map((i) => i.operation.clientOperationId));

  await mutate((current) => {
    for (const item of current) {
      if (!dueIds.has(item.operation.clientOperationId)) continue;
      item.attempts += 1;
      item.status = "failed";
      item.lastError = reason;
      item.nextAttemptAt =
        Date.now() + retryDelayMs(item.attempts, item.operation.clientOperationId);
    }
  });
}
