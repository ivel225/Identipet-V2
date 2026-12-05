import AsyncStorage from "@react-native-async-storage/async-storage";
import { randomUUID } from "expo-crypto";
import {
  PET_SEX_CHOICE_MESSAGE,
  REGISTRATION_FORBIDDEN_MESSAGE,
  SYNC_PATH,
  SYNC_RECEIPTS_PATH,
  can,
  householdLocationSchema,
  isPetSexChoice,
  ownerInputSchema,
  petInputSchema,
  retryDelayMs,
  syncOperationSchema,
  type Capability,
  type HouseholdLocationInput,
  type SyncOperation,
  type SyncOperationOutcome,
  type ScanResolution,
  type SyncReceipt,
  type UserRole,
} from "@identipet/domain";
import { queueOwner, type QueueOwner } from "./queue-owner";
import { identityHeaders, type RequestTiming } from "./api";
import { parseServerTiming, type ServerSplit } from "@identipet/domain";
import { activeScope, scopeFor, scopeId, type StaffScope } from "./scope";
import { vaultMutator, vaultRead, vaultWrite } from "./vault";
import { archiveSyncOperations } from "./sync-log-archive";
import { monoNow, type MonoStamp } from "./clock";
import { notifyQueued } from "./queue-events";

/**
 * The offline outbox, version 2.
 *
 * Field staff capture registrations and scan logs with no signal. Every capture
 * is written to durable storage FIRST, then sent when the network and the
 * credential allow. The device is the source of truth until the server returns
 * a receipt.
 *
 * ## The rules
 *
 *   1. `clientOperationId` is minted ONCE, at capture, and every retry carries
 *      it. That is what lets the server recognise a replay and return the
 *      original record instead of making a second one.
 *   2. Nothing leaves the queue except by a person discarding it (refused while
 *      it may be in flight) or by tidying something already Synced.
 *   3. **Synced** means a matching receipt is stored on this phone: the
 *      server's id, its original persistence time, and the account it was
 *      applied for. A 200 with mixed outcomes is mixed; each item gets its own.
 *   4. A Synced item never goes back. A late failure for an item that a later
 *      request already settled is ignored.
 *
 * ## Storage
 *
 * One sealed list per staff account and deployment (vault.ts), so a second
 * person on the phone neither sees nor sends the first person's captures. The
 * captured record and its pending operation are ONE item in ONE write: a crash
 * leaves both or neither. `localSavedAt` and `queuedAt` are the observed time
 * that write completed, recorded in a follow-up write; a crash between the two
 * leaves the capture intact with the time marked unknown, never invented.
 *
 * ## States shown to staff
 *
 *   * Pending  — durable on the phone, waiting (network, credential, parent,
 *                backoff); `reason` says which.
 *   * Syncing  — handed to the network, or awaiting a receipt that proves it.
 *   * Synced   — receipt stored.
 *   * Failed   — the last attempt failed. `needsAttention` separates "will
 *                retry by itself" from "a person must act" (rejected payload,
 *                invalid reference, a refused parent, a receipt for another
 *                account).
 *
 * ## Attempts
 *
 * `attempts` goes up once per dispatch, written BEFORE the request leaves, so a
 * restart keeps the count. Waiting for signal, a credential or a parent, and
 * building the request, do not count. A request interrupted by a restart is
 * recorded as uncertain and retried with the same id; the server's idempotency
 * ledger turns that into the original receipt.
 */

const NAME = "outbox.v2";
const LEGACY_KEY = "identipet.outbox.v1";
const MAX_ATTEMPT_LOG = 10;

/** Server batch limit, mirroring syncRequestSchema. */
export const MAX_BATCH = 50;

export type ItemState = "pending" | "syncing" | "synced" | "failed";

export type ItemReason =
  // waiting, no attempt consumed
  | "waiting_network"
  | "waiting_credentials"
  | "waiting_parent"
  | "waiting_earlier_change"
  | "backoff"
  // after a dispatch whose outcome is unknown
  | "uncertain"
  | "awaiting_receipt"
  // retryable server answers
  | "rate_limited"
  | "server_error"
  | "parent_pending"
  | "parent_retryable"
  | "batch_refused"
  // needs attention
  | "invalid_payload"
  | "invalid_reference"
  | "forbidden"
  | "conflict"
  | "parent_rejected"
  | "earlier_change_rejected"
  | "receipt_scope_mismatch"
  | "legacy_rejected";

export interface AttemptRecord {
  requestId: string;
  startedAt: string;
  finishedAt?: string;
  result?: "applied" | "duplicate" | "rejected" | "failed" | "network" | "http" | "interrupted";
}

export interface Receipt {
  entityId: string;
  /** Database persistence time, as the server reported it. Null only for pre-upgrade servers. */
  persistedAt: string | null;
  status: "applied" | "duplicate";
  profileId: string | null;
  evidence: "response" | "lookup" | "legacy";
}

export interface DraftEditEntry {
  savedAt: string;
  previousPayload: Record<string, unknown>;
  payload: Record<string, unknown>;
}

export interface QueueItem {
  version: 2;
  operation: SyncOperation;
  /** Who queued it, for display. The scope of the store is the real binding. */
  owner?: QueueOwner;
  state: ItemState;
  reason?: ItemReason;
  needsAttention?: boolean;
  /** Operator-safe text only. Never a stack, token or payload. */
  lastError?: string;
  attempts: number;
  attemptLog: AttemptRecord[];
  /** Earliest time this may be dispatched again. */
  nextAttemptAt: number;
  inFlight?: { requestId: string; startedAt: string };
  /** Server id, once a receipt arrived. */
  entityId?: string;
  receipt?: Receipt;
  /** ISO UTC. Observed completion of the durable write; null if a crash hid it. */
  localSavedAt: string | null;
  localSavedAtUnknown?: boolean;
  /** ISO UTC. When the operation first became durably pending (same write). */
  queuedAt: string | null;
  /** ISO UTC. When the matching receipt was received and validated. */
  cloudAckReceivedAt?: string;
  /** The same moment on the monotonic clock, for the reconnect delay. */
  cloudAckMono?: MonoStamp;
  /** ISO UTC. When the receipt and its reconciliation were written here. */
  reconciledAt?: string;
  /** Migrated from the version 1 queue; its timestamps were never recorded. */
  legacy?: boolean;
  /** Set when this item corrects an earlier one, which is kept for history. */
  correctionOf?: string;
  correctedBy?: string;
  /** Send alone: an earlier batch containing it was refused as a whole. */
  isolate?: boolean;
  /** For the Queue: the record an edit or archive is for, as it was named then. */
  subjectName?: string;
  /** An edit or archive applied: the record's version after it. */
  recordVersion?: number;
  /** An edit refused as stale: the version the register holds now. */
  currentVersion?: number;
  /**
   * An offline scan the server identified when it arrived, already redacted
   * for this account exactly as an online scan would be. Sealed with the queue.
   */
  identification?: ScanResolution;
  /** ISO UTC. Set when an unsent capture was edited in place on this phone. */
  editedAt?: string;
  /** Chronological record of offline edits saved on this phone before sync. */
  editHistory?: DraftEditEntry[];
}

export interface OutboxSnapshot {
  items: QueueItem[];
  pending: number;
  syncing: number;
  synced: number;
  failed: number;
  /** The part of `failed` a person must act on. */
  needsAttention: number;
  /** Alias kept for the status line: the needs-attention count. */
  rejected: number;
  /** Set when stored work could not be read; preserved, not lost. */
  storageProblem: string | null;
}

// ---------------------------------------------------------------------------
// Scope and storage
// ---------------------------------------------------------------------------

let guestDeployment = "http://localhost:3000";

/** Where captures go when nobody is signed in (development fixtures only). */
export function setGuestDeployment(baseUrl: string): void {
  guestDeployment = baseUrl;
}

export const GUEST_PROFILE = "guest";

/** The scope new work belongs to: the signed-in account, or the guest scope. */
export function workScope(): StaffScope {
  return activeScope() ?? scopeFor(GUEST_PROFILE, guestDeployment);
}

const problems = new Map<string, string>();

const rawMutate = vaultMutator<QueueItem>(NAME, (scope, preservedAs) => {
  problems.set(
    scopeId(scope),
    preservedAs
      ? "Some queued work on this phone could not be read. It has been kept, sealed, and new work is saved separately. Report this to the office."
      : "Queued work on this phone could not be read. Nothing new can be saved until this is resolved. Report this to the office.",
  );
});

let legacyMigration: Promise<void> | null = null;
const recovered = new Set<string>();

/**
 * Every read-modify-write on one scope's queue, serialised, after the legacy
 * queue has been migrated and — once per process — interrupted work recovered.
 *
 * The drain never holds this across its POST: it reads, releases, sends, and
 * comes back through here to apply outcomes to the queue as it is by then.
 */
async function mutate<R>(
  scope: StaffScope,
  change: (items: QueueItem[]) => R | Promise<R>,
): Promise<R> {
  await migrateLegacyQueue(scope);
  const id = scopeId(scope);
  return rawMutate(scope, (items) => {
    if (!recovered.has(id)) {
      recovered.add(id);
      recoverInterrupted(items);
    }
    return change(items);
  });
}

/**
 * After a restart: a dispatch with no recorded end is uncertain, and a capture
 * whose follow-up timestamp write never happened has an unknown save time.
 */
export function recoverInterrupted(items: QueueItem[]): void {
  for (const item of items) {
    if (item.inFlight) {
      const attempt = item.attemptLog.find((a) => a.requestId === item.inFlight!.requestId);
      if (attempt && !attempt.finishedAt) attempt.result = "interrupted";
      delete item.inFlight;
      if (item.state === "syncing" && item.reason !== "awaiting_receipt") {
        item.state = "failed";
        item.reason = "uncertain";
        item.nextAttemptAt = 0;
      }
    }
    if (!item.legacy && item.localSavedAt === null && !item.localSavedAtUnknown) {
      item.localSavedAtUnknown = true;
    }
  }
}

/**
 * The list as stored. The first read in a process goes through `mutate` so the
 * recovery above is written; after that a plain read is enough, since each
 * write is a single atomic `setItem`.
 */
async function readItems(scope: StaffScope): Promise<QueueItem[]> {
  if (!recovered.has(scopeId(scope))) return mutate(scope, (items) => items.map((i) => i));
  await migrateLegacyQueue(scope);
  const read = await vaultRead<QueueItem[]>(scope, NAME);
  if (read.kind === "ok") return Array.isArray(read.value) ? read.value : [];
  if (read.kind === "unreadable") {
    problems.set(
      scopeId(scope),
      "Some queued work on this phone could not be read. It has been kept, sealed. Report this to the office.",
    );
  }
  return [];
}

export function summarise(items: QueueItem[], storageProblem: string | null): OutboxSnapshot {
  const count = (fn: (i: QueueItem) => boolean) => items.filter(fn).length;
  // A rejected capture that was corrected and resent is history, not a failure to act on.
  const open = (i: QueueItem) => !i.correctedBy;
  const needsAttention = count((i) => open(i) && i.state === "failed" && i.needsAttention === true);
  return {
    items,
    pending: count((i) => i.state === "pending"),
    syncing: count((i) => i.state === "syncing"),
    synced: count((i) => i.state === "synced"),
    failed: count((i) => open(i) && i.state === "failed"),
    needsAttention,
    rejected: needsAttention,
    storageProblem,
  };
}

export async function snapshot(scope: StaffScope = workScope()): Promise<OutboxSnapshot> {
  let items: QueueItem[] = [];
  try {
    items = await readItems(scope);
  } catch {
    // The problem message below says why; nothing is shown as lost.
  }
  return summarise(items, problems.get(scopeId(scope)) ?? null);
}

/** Server ids by operation id, for photographs and tag links waiting on an animal. */
export async function appliedEntityIds(
  scope: StaffScope = workScope(),
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (const item of await readItems(scope)) {
    if (item.state === "synced" && item.entityId) {
      map.set(item.operation.clientOperationId, item.entityId);
    }
  }
  return map;
}

// ---------------------------------------------------------------------------
// Legacy (version 1) queue
// ---------------------------------------------------------------------------

interface LegacyItem {
  operation: SyncOperation;
  owner?: QueueOwner;
  status: "pending" | "failed" | "rejected" | "done";
  attempts?: number;
  nextAttemptAt?: number;
  lastError?: string;
  entityId?: string;
}

export function fromLegacy(old: LegacyItem): QueueItem {
  const base: QueueItem = {
    version: 2,
    operation: old.operation,
    ...(old.owner ? { owner: old.owner } : {}),
    state: "pending",
    attempts: Math.max(0, Math.trunc(old.attempts ?? 0)),
    attemptLog: [],
    nextAttemptAt: old.nextAttemptAt ?? 0,
    localSavedAt: null,
    localSavedAtUnknown: true,
    queuedAt: null,
    legacy: true,
    ...(old.lastError ? { lastError: old.lastError } : {}),
  };
  switch (old.status) {
    case "done":
      return old.entityId
        ? {
            ...base,
            state: "synced",
            entityId: old.entityId,
            receipt: {
              entityId: old.entityId,
              persistedAt: null,
              status: "applied",
              profileId: old.owner?.profileId ?? null,
              evidence: "legacy",
            },
          }
        : // Done with no id is not evidence: send again, the server dedupes.
          { ...base, state: "pending", reason: "uncertain" };
    case "rejected":
      return { ...base, state: "failed", needsAttention: true, reason: "legacy_rejected" };
    case "failed":
      return { ...base, state: "failed", reason: "backoff" };
    default:
      return base;
  }
}

/**
 * Move the version 1 queue (plain storage, one list for everybody) into each
 * owner's sealed version 2 queue. Items with no owner go to the scope that
 * first loads, which is who would have sent them before. The old key is
 * removed only after every target was written; a crash in between re-runs it,
 * and operation ids keep that from duplicating anything.
 */
export function migrateLegacyQueue(firstScope: StaffScope): Promise<void> {
  legacyMigration ??= migrateLegacyOnce(firstScope).catch(() => {
    // Any step failed: the old key is still there, so the next read tries again.
    legacyMigration = null;
  });
  return legacyMigration;
}

async function migrateLegacyOnce(firstScope: StaffScope): Promise<void> {
  const raw = await AsyncStorage.getItem(LEGACY_KEY);
  if (!raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    /*
      Unreadable legacy queue: the bytes are preserved, never dropped — and
      sealed under the first account's key rather than left in the clear,
      since they may hold contact details.
    */
    await vaultWrite(firstScope, `outbox.v1.unreadable.${Date.now()}`, raw);
    await AsyncStorage.removeItem(LEGACY_KEY);
    return;
  }
  const old = Array.isArray(parsed) ? (parsed as LegacyItem[]) : [];
  const byScope = new Map<string, { scope: StaffScope; items: QueueItem[] }>();
  for (const item of old) {
    if (!item?.operation?.clientOperationId) continue;
    const scope = item.owner ? scopeFor(item.owner.profileId, item.owner.baseUrl) : firstScope;
    const id = scopeId(scope);
    if (!byScope.has(id)) byScope.set(id, { scope, items: [] });
    byScope.get(id)!.items.push(fromLegacy(item));
  }
  for (const { scope, items } of byScope.values()) {
    await rawMutate(scope, (current) => {
      const have = new Set(current.map((i) => i.operation.clientOperationId));
      for (const item of items) {
        if (!have.has(item.operation.clientOperationId)) current.push(item);
      }
    });
  }
  await AsyncStorage.removeItem(LEGACY_KEY);
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

type OwnerDraftOp = Extract<SyncOperation, { entity: "owner_draft" }>;
type PetDraftOp = Extract<SyncOperation, { entity: "pet_draft" }>;
type LocationOp = Extract<SyncOperation, { entity: "household_location" }>;
type ScanOp = Extract<SyncOperation, { entity: "scan_event" }>;
type RecordOp = Extract<
  SyncOperation,
  { entity: "pet_update" | "owner_update" | "pet_archive" | "owner_archive" }
>;

/** The existing record an edit or archive is for. */
export function recordTargetOf(op: SyncOperation): { kind: "pet" | "owner"; id: string } | null {
  if (op.entity === "pet_update" || op.entity === "pet_archive")
    return { kind: "pet", id: op.petId };
  if (op.entity === "owner_update" || op.entity === "owner_archive") {
    return { kind: "owner", id: op.ownerId };
  }
  return null;
}

export type CapturePayload =
  | { entity: "owner_draft"; payload: OwnerDraftOp["payload"] }
  | {
      entity: "pet_draft";
      /*
        The operation that creates this animal's household, when that household
        was captured offline and has no server id yet. Omit it for an animal
        added to a household that already exists, and give payload.ownerId —
        the contract refuses both or neither.
      */
      ownerClientOperationId?: string;
      payload: PetDraftOp["payload"];
    }
  | {
      entity: "household_location";
      ownerId?: string;
      ownerClientOperationId?: string;
      payload: LocationOp["payload"];
    }
  | { entity: "scan_event"; payload: ScanOp["payload"] }
  | Omit<RecordOp, "clientOperationId" | "capturedAt">;

export class CaptureNotSaved extends Error {
  constructor(
    message: string,
    readonly cause: "invalid" | "storage" | "forbidden",
  ) {
    super(message);
    this.name = "CaptureNotSaved";
  }
}

export interface SavedCapture {
  clientOperationId: string;
  /** Null when the capture is durable but its save time could not be recorded. */
  localSavedAt: string | null;
}

/**
 * Save a capture and its pending operation in one durable write.
 *
 * Resolves only after the write completed — the moment the screen may say
 * "Saved on this phone". Throws `CaptureNotSaved` otherwise, and the caller
 * keeps the form as it was. `clientOperationId` may be supplied only by the
 * scan screen, which mints it before an online lookup so a lookup that timed
 * out and a log saved afterwards are one event.
 */
export async function save(
  capture: CapturePayload,
  options: {
    scope?: StaffScope;
    clientOperationId?: string;
    capturedAt?: number;
    correctionOf?: string;
    subjectName?: string;
  } = {},
): Promise<SavedCapture> {
  // Read now: a sign-in change while the write waits must not re-home it.
  const scope = options.scope ?? workScope();
  const owner = queueOwner();
  const clientOperationId = options.clientOperationId ?? randomUUID();
  const operation = {
    clientOperationId,
    capturedAt: options.capturedAt ?? Date.now(),
    ...capture,
  };

  const parsed = syncOperationSchema.safeParse(operation);
  if (!parsed.success) {
    throw new CaptureNotSaved("This capture is incomplete and was not saved.", "invalid");
  }

  try {
    await mutate(scope, (items) => {
      if (items.some((i) => i.operation.clientOperationId === clientOperationId)) return;
      items.push({
        version: 2,
        operation: parsed.data,
        ...(owner ? { owner } : {}),
        state: "pending",
        attempts: 0,
        attemptLog: [],
        nextAttemptAt: 0,
        localSavedAt: null,
        queuedAt: null,
        ...(options.correctionOf ? { correctionOf: options.correctionOf } : {}),
        ...(options.subjectName ? { subjectName: options.subjectName } : {}),
      });
      if (options.correctionOf) {
        const original = items.find((i) => i.operation.clientOperationId === options.correctionOf);
        if (original) original.correctedBy = clientOperationId;
        /*
          The original's dependants follow the correction. A pet or location
          queued against the rejected household was never applied (its parent
          never was), so pointing it at the corrected household changes nothing
          the server holds — and lifts the "household needs attention first"
          block, since the household it waits for now has a chance.
        */
        for (const child of items) {
          const ref = child.operation as { ownerClientOperationId?: string };
          if (ref.ownerClientOperationId !== options.correctionOf || child.state === "synced") {
            continue;
          }
          ref.ownerClientOperationId = clientOperationId;
          if (child.reason === "parent_rejected") {
            child.state = "pending";
            delete child.reason;
            delete child.needsAttention;
            delete child.lastError;
            child.nextAttemptAt = 0;
          }
        }
      }
    });
  } catch {
    throw new CaptureNotSaved(
      "This phone could not save the capture. Nothing was lost from the form; try again.",
      "storage",
    );
  }

  // Observed completion of the durable write, recorded beside it.
  const observed = new Date().toISOString();
  let localSavedAt: string | null = observed;
  try {
    await mutate(scope, (items) => {
      const item = items.find((i) => i.operation.clientOperationId === clientOperationId);
      if (item && item.localSavedAt === null) {
        item.localSavedAt = observed;
        item.queuedAt = observed;
        delete item.localSavedAtUnknown;
      }
    });
  } catch {
    /*
      The capture is durable; only its timestamp is missing. Nothing claims a
      time that was not stored: the caller gets null, and the item is marked
      unknown on the next start.
    */
    localSavedAt = null;
  }
  notifyQueued();
  return { clientOperationId, localSavedAt };
}

/** Records a capture and returns its operation id. Throws if it was not saved. */
export async function enqueue(capture: CapturePayload): Promise<string> {
  return (await save(capture)).clientOperationId;
}

/**
 * Queue an edit or archive of a record already in the register.
 *
 * `cachedVersion` is the version of the saved copy the person edited. Each
 * change the server applies moves the version on by one, so a second change to
 * the same record queued before the first is sent is based on the version the
 * first will produce — they are sent in order, and if the first is refused the
 * second is refused as stale too, rather than overwriting anything. A change
 * whose record changed meanwhile on the server comes back as a conflict, which
 * the Queue shows; nothing is ever merged silently.
 */
export async function queueRecordChange(
  change: Omit<RecordOp, "clientOperationId" | "capturedAt" | "baseVersion">,
  cachedVersion: number,
  scope: StaffScope = workScope(),
  subjectName?: string,
): Promise<SavedCapture> {
  const target = recordTargetOf(change as SyncOperation)!;
  const items = await readItems(scope);
  const earlier = items.filter((i) => {
    const other = recordTargetOf(i.operation);
    return (
      other?.kind === target.kind &&
      other.id === target.id &&
      i.state !== "synced" &&
      !i.correctedBy &&
      !(i.state === "failed" && i.needsAttention)
    );
  });
  // A change already applied moved the record on, even if the saved copy has not caught up.
  const known = items
    .filter((i) => {
      const other = recordTargetOf(i.operation);
      return other?.kind === target.kind && other.id === target.id && i.state === "synced";
    })
    .reduce((version, i) => Math.max(version, i.recordVersion ?? 0), cachedVersion);
  const chained = earlier.reduce(
    (version, i) => Math.max(version, ((i.operation as RecordOp).baseVersion ?? 0) + 1),
    known,
  );
  return save({ ...change, baseVersion: chained } as CapturePayload, { scope, subjectName });
}

/** Unsent edits and archives for one record, oldest first, for its screen. */
export async function pendingRecordChanges(
  kind: "pet" | "owner",
  id: string,
  scope: StaffScope = workScope(),
): Promise<QueueItem[]> {
  return (await readItems(scope)).filter((i) => {
    const target = recordTargetOf(i.operation);
    return target?.kind === kind && target.id === id && i.state !== "synced" && !i.correctedBy;
  });
}

/**
 * Correct and resubmit a capture that needs attention. The original stays, with
 * its failed history, linked to the correction both ways.
 */
export async function resubmitCorrected(
  originalId: string,
  capture: CapturePayload,
  scope: StaffScope = workScope(),
): Promise<SavedCapture> {
  return save(capture, { scope, correctionOf: originalId });
}

export type EditCaptureInput =
  | {
      entity: "owner_draft";
      payload: Record<string, unknown>;
      location?: HouseholdLocationInput | "clear" | null;
    }
  | {
      entity: "pet_draft";
      payload: Record<string, unknown>;
    };

export type EditCaptureResult =
  | { kind: "updated_in_place"; clientOperationId: string; localSavedAt: string | null }
  | {
      kind: "queued_record_change";
      entityId: string;
      changeOperationId: string | null;
      locationOperationId: string | null;
      unheldChanged: string[];
    };

const petDraftFieldsSchema = petInputSchema.omit({ ownerId: true });

function asFormStrings(
  raw: Record<string, unknown>,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = raw[key];
    out[key] = value == null ? "" : String(value);
  }
  return out;
}

const OWNER_EDIT_KEYS = [
  "firstName",
  "middleName",
  "lastName",
  "contactNumber",
  "email",
  "addressLine",
  "barangayId",
] as const;

const PET_EDIT_KEYS = [
  "name",
  "species",
  "breed",
  "sex",
  "color",
  "birthDate",
  "distinguishingMarks",
] as const;

const OWNER_SYNC_CHANGE_KEYS = ["firstName", "middleName", "lastName", "barangayId"] as const;
const OWNER_UNHELD_CHANGE_KEYS = ["contactNumber", "email", "addressLine"] as const;
const PET_SYNC_CHANGE_KEYS = [
  "name",
  "species",
  "sex",
  "breed",
  "color",
  "distinguishingMarks",
] as const;

function canEditOffline(options: {
  role?: UserRole;
  capabilities?: readonly Capability[] | null;
}): boolean {
  if (options.capabilities) return options.capabilities.includes("edit_verified_records");
  if (options.role) return can({ role: options.role, active: true }, "edit_verified_records");
  return true;
}

/**
 * Edit a waiting capture in place in the outbox (same `localId` and
 * `clientOperationId`).
 *
 * If the capture is in flight right now, waits for that send to finish rather
 * than overwriting the request on the wire:
 *   - accepted → queues the diff via `queueRecordChange` against the new
 *     server version (plus location if provided);
 *   - failed → applies the edit to the waiting capture in place.
 */
export async function editCapture(
  clientOperationId: string,
  input: EditCaptureInput,
  options: {
    scope?: StaffScope;
    role?: UserRole;
    capabilities?: readonly Capability[] | null;
  } = {},
): Promise<EditCaptureResult> {
  if (!canEditOffline(options)) {
    throw new CaptureNotSaved("You do not have permission to edit records.", "forbidden");
  }

  const scope = options.scope ?? workScope();

  let validatedOwner: OwnerDraftOp["payload"] | null = null;
  let validatedPet: Omit<PetDraftOp["payload"], "ownerId"> | null = null;
  let validatedLocation: HouseholdLocationInput | "clear" | undefined;

  if (input.entity === "owner_draft") {
    const parsed = ownerInputSchema.safeParse(asFormStrings(input.payload, OWNER_EDIT_KEYS));
    if (!parsed.success) {
      throw new CaptureNotSaved("This capture is incomplete and was not saved.", "invalid");
    }
    validatedOwner = parsed.data;
    if (input.location === "clear") {
      validatedLocation = "clear";
    } else if (input.location) {
      const parsedLoc = householdLocationSchema.safeParse(input.location);
      if (!parsedLoc.success) {
        throw new CaptureNotSaved("This household location is invalid.", "invalid");
      }
      validatedLocation = parsedLoc.data;
    }
  } else {
    const parsed = petDraftFieldsSchema.safeParse(asFormStrings(input.payload, PET_EDIT_KEYS));
    if (!parsed.success) {
      throw new CaptureNotSaved("This capture is incomplete and was not saved.", "invalid");
    }
    validatedPet = parsed.data;
  }

  const initialItems = await readItems(scope);
  const initialTarget = initialItems.find(
    (i) => i.operation.clientOperationId === clientOperationId,
  );
  if (!initialTarget) {
    throw new CaptureNotSaved("This capture is no longer in the queue.", "invalid");
  }
  if (Boolean(initialTarget.inFlight) || initialTarget.state === "syncing") {
    const activeDrain = running.get(scopeId(scope));
    if (activeDrain) {
      await activeDrain.promise.catch(() => undefined);
    }
  }

  const currentItems = await readItems(scope);
  const target = currentItems.find((i) => i.operation.clientOperationId === clientOperationId);
  if (!target) {
    throw new CaptureNotSaved("This capture is no longer in the queue.", "invalid");
  }
  if (target.operation.entity !== input.entity) {
    throw new CaptureNotSaved("This capture cannot be edited with that form.", "invalid");
  }
  if (target.reason === "forbidden") {
    throw new CaptureNotSaved(target.lastError ?? REGISTRATION_FORBIDDEN_MESSAGE, "forbidden");
  }
  if (
    Boolean(target.inFlight) ||
    (target.state === "syncing" && target.reason !== "awaiting_receipt")
  ) {
    throw new CaptureNotSaved(
      "This capture is currently being sent. Wait for it to finish and try again.",
      "storage",
    );
  }

  const nowIso = new Date().toISOString();

  // In-flight send was accepted: queue follow-up changes against the new server record.
  if ((target.state === "synced" || target.reason === "awaiting_receipt") && target.entityId) {
    const entityId = target.entityId;
    const unheldChanged: string[] = [];
    let changeOperationId: string | null = null;
    let locationOperationId: string | null = null;

    if (input.entity === "owner_draft" && validatedOwner) {
      const previous = (target.operation as OwnerDraftOp).payload;
      const patch: Record<string, unknown> = {};
      for (const key of OWNER_SYNC_CHANGE_KEYS) {
        if ((validatedOwner[key] ?? null) !== (previous[key] ?? null)) {
          patch[key] = validatedOwner[key];
        }
      }
      for (const key of OWNER_UNHELD_CHANGE_KEYS) {
        if ((validatedOwner[key] ?? null) !== (previous[key] ?? null)) {
          unheldChanged.push(key);
        }
      }
      const syncedLocations = currentItems.filter(
        (i) =>
          i.operation.entity === "household_location" &&
          i.operation.ownerClientOperationId === clientOperationId &&
          i.state === "synced",
      ).length;
      const serverVersion = (target.recordVersion ?? 1) + syncedLocations;
      const subjectName = [validatedOwner.firstName, validatedOwner.lastName]
        .filter(Boolean)
        .join(" ");

      if (Object.keys(patch).length > 0) {
        const queued = await queueRecordChange(
          { entity: "owner_update", ownerId: entityId, payload: patch } as never,
          serverVersion,
          scope,
          subjectName,
        );
        changeOperationId = queued.clientOperationId;
      }
      if (validatedLocation && validatedLocation !== "clear") {
        const queuedLoc = await save(
          { entity: "household_location", ownerId: entityId, payload: validatedLocation },
          { scope },
        );
        locationOperationId = queuedLoc.clientOperationId;
      }
      await mutate(scope, (items) => {
        const settled = items.find((i) => i.operation.clientOperationId === clientOperationId);
        if (settled) {
          settled.editHistory = [
            ...(settled.editHistory ?? []),
            {
              savedAt: nowIso,
              previousPayload: previous as Record<string, unknown>,
              payload: validatedOwner as Record<string, unknown>,
            },
          ];
        }
      });
    } else if (input.entity === "pet_draft" && validatedPet) {
      const previous = (target.operation as PetDraftOp).payload;
      const patch: Record<string, unknown> = {};
      for (const key of PET_SYNC_CHANGE_KEYS) {
        if ((validatedPet[key] ?? null) !== (previous[key] ?? null)) {
          patch[key] = validatedPet[key];
        }
      }
      if ((validatedPet.birthDate ?? null) !== (previous.birthDate ?? null)) {
        unheldChanged.push("birthDate");
      }
      const serverVersion = target.recordVersion ?? 1;
      if (Object.keys(patch).length > 0) {
        const queued = await queueRecordChange(
          { entity: "pet_update", petId: entityId, payload: patch } as never,
          serverVersion,
          scope,
          validatedPet.name,
        );
        changeOperationId = queued.clientOperationId;
      }
      await mutate(scope, (items) => {
        const settled = items.find((i) => i.operation.clientOperationId === clientOperationId);
        if (settled) {
          settled.editHistory = [
            ...(settled.editHistory ?? []),
            {
              savedAt: nowIso,
              previousPayload: previous as Record<string, unknown>,
              payload: validatedPet as Record<string, unknown>,
            },
          ];
        }
      });
    }

    return {
      kind: "queued_record_change",
      entityId,
      changeOperationId,
      locationOperationId,
      unheldChanged,
    };
  }

  const owner = queueOwner();
  try {
    await mutate(scope, (items) => {
      const current = items.find((i) => i.operation.clientOperationId === clientOperationId);
      if (!current) {
        throw new CaptureNotSaved("This capture is no longer in the queue.", "invalid");
      }
      if (current.state === "synced" || Boolean(current.inFlight) || current.state === "syncing") {
        throw new CaptureNotSaved(
          "This capture is being sent or has already synced. Refresh and try again.",
          "storage",
        );
      }
      if (input.entity === "owner_draft" && validatedOwner) {
        const op = current.operation as OwnerDraftOp;
        const previousPayload = { ...op.payload } as Record<string, unknown>;
        current.operation = { ...op, payload: validatedOwner };
        current.editHistory = [
          ...(current.editHistory ?? []),
          {
            savedAt: nowIso,
            previousPayload,
            payload: { ...validatedOwner } as Record<string, unknown>,
          },
        ];
        current.editedAt = nowIso;
        current.localSavedAt = nowIso;
        delete current.localSavedAtUnknown;
        current.state = "pending";
        delete current.reason;
        delete current.needsAttention;
        delete current.lastError;
        delete current.isolate;
        current.nextAttemptAt = 0;

        for (const child of items) {
          const ref = child.operation as { ownerClientOperationId?: string };
          if (ref.ownerClientOperationId !== clientOperationId || child.state === "synced") {
            continue;
          }
          if (child.reason === "parent_rejected") {
            child.state = "pending";
            delete child.reason;
            delete child.needsAttention;
            delete child.lastError;
            child.nextAttemptAt = 0;
          }
        }

        if (validatedLocation === "clear") {
          for (let idx = items.length - 1; idx >= 0; idx--) {
            const candidate = items[idx]!;
            if (
              candidate.operation.entity === "household_location" &&
              candidate.operation.ownerClientOperationId === clientOperationId &&
              candidate.state !== "synced" &&
              !unresolved(candidate)
            ) {
              items.splice(idx, 1);
            }
          }
        } else if (validatedLocation) {
          const existingLoc = items.find(
            (i) =>
              i.operation.entity === "household_location" &&
              i.operation.ownerClientOperationId === clientOperationId &&
              i.state !== "synced",
          );
          if (existingLoc && !unresolved(existingLoc)) {
            const locOp = existingLoc.operation as LocationOp;
            const prevLoc = { ...locOp.payload } as Record<string, unknown>;
            existingLoc.operation = { ...locOp, payload: validatedLocation };
            existingLoc.editHistory = [
              ...(existingLoc.editHistory ?? []),
              {
                savedAt: nowIso,
                previousPayload: prevLoc,
                payload: { ...validatedLocation } as Record<string, unknown>,
              },
            ];
            existingLoc.editedAt = nowIso;
            existingLoc.localSavedAt = nowIso;
            delete existingLoc.localSavedAtUnknown;
            existingLoc.state = "pending";
            delete existingLoc.reason;
            delete existingLoc.needsAttention;
            delete existingLoc.lastError;
            delete existingLoc.isolate;
            existingLoc.nextAttemptAt = 0;
          } else if (!existingLoc) {
            const locOpId = randomUUID();
            items.push({
              version: 2,
              operation: {
                clientOperationId: locOpId,
                entity: "household_location",
                capturedAt: Date.now(),
                ownerClientOperationId: clientOperationId,
                payload: validatedLocation,
              },
              ...(owner ? { owner } : {}),
              state: "pending",
              attempts: 0,
              attemptLog: [],
              nextAttemptAt: 0,
              localSavedAt: nowIso,
              queuedAt: nowIso,
              editedAt: nowIso,
            });
          }
        }
      } else if (input.entity === "pet_draft" && validatedPet) {
        const op = current.operation as PetDraftOp;
        const previousPayload = { ...op.payload } as Record<string, unknown>;
        const preservedOwnerId = op.payload.ownerId;
        current.operation = {
          ...op,
          payload: preservedOwnerId ? { ...validatedPet, ownerId: preservedOwnerId } : validatedPet,
        };
        current.editHistory = [
          ...(current.editHistory ?? []),
          {
            savedAt: nowIso,
            previousPayload,
            payload: { ...validatedPet } as Record<string, unknown>,
          },
        ];
        current.editedAt = nowIso;
        current.localSavedAt = nowIso;
        delete current.localSavedAtUnknown;
        current.state = "pending";
        delete current.reason;
        delete current.needsAttention;
        delete current.lastError;
        delete current.isolate;
        current.nextAttemptAt = 0;
      }
    });
  } catch (error) {
    if (error instanceof CaptureNotSaved) throw error;
    throw new CaptureNotSaved(
      "This phone could not save the edit. Nothing was lost from the form; try again.",
      "storage",
    );
  }

  notifyQueued();
  return { kind: "updated_in_place", clientOperationId, localSavedAt: nowIso };
}

// ---------------------------------------------------------------------------
// Tidying and discarding
// ---------------------------------------------------------------------------

/**
 * Drop Synced items. `keepReferenced` holds operation ids something else still
 * needs (a photograph waiting on its animal); `keepIds` holds ids an unfinished
 * sync run still measures. Both are required, so no caller can forget them.
 */
export async function clearCompleted(
  keepReferenced: ReadonlySet<string>,
  scope: StaffScope = workScope(),
  keepIds: ReadonlySet<string> = new Set(),
): Promise<void> {
  await mutate(scope, async (items) => {
    const childRefs = new Set(
      items
        .filter((i) => i.state !== "synced")
        .map((i) => (i.operation as { ownerClientOperationId?: string }).ownerClientOperationId)
        .filter((id): id is string => Boolean(id)),
    );
    const keep: QueueItem[] = [];
    const cleared: QueueItem[] = [];
    for (const i of items) {
      const id = i.operation.clientOperationId;
      const shouldKeep =
        i.state !== "synced" ||
        keepReferenced.has(id) ||
        keepIds.has(id) ||
        childRefs.has(id) ||
        Boolean(i.correctedBy || i.correctionOf);
      (shouldKeep ? keep : cleared).push(i);
    }
    // Commit timing evidence first. On failure the original items remain available.
    await archiveSyncOperations(scope, cleared);
    items.length = 0;
    items.push(...keep);
  });
}

export type DiscardResult =
  | { kind: "discarded"; count: number; petOperationIds: string[] }
  /** In flight, or sent with no answer yet: the server may already hold it. */
  | { kind: "sending" }
  | { kind: "sent" }
  | { kind: "not_found" };

function unresolved(item: QueueItem): boolean {
  return (
    Boolean(item.inFlight) ||
    item.state === "syncing" ||
    item.reason === "uncertain" ||
    item.reason === "awaiting_receipt"
  );
}

/**
 * Throw away a capture that has not reached the server, with what depends on
 * it. Refused once it is Synced (archive the record instead) and while any of
 * it may be in flight or unresolved — the server may already have applied it,
 * and discarding would make the phone forget a record that exists.
 */
export async function discard(
  clientOperationId: string,
  scope: StaffScope = workScope(),
): Promise<DiscardResult> {
  let result: DiscardResult = { kind: "not_found" };
  await mutate(scope, (items) => {
    const target = items.find((i) => i.operation.clientOperationId === clientOperationId);
    if (!target) return;
    if (target.state === "synced") {
      result = { kind: "sent" };
      return;
    }
    const doomed = new Set([clientOperationId]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const item of items) {
        const parent = (item.operation as { ownerClientOperationId?: string })
          .ownerClientOperationId;
        const id = item.operation.clientOperationId;
        if (parent && doomed.has(parent) && !doomed.has(id) && item.state !== "synced") {
          doomed.add(id);
          grew = true;
        }
      }
    }
    if (items.some((i) => doomed.has(i.operation.clientOperationId) && unresolved(i))) {
      result = { kind: "sending" };
      return;
    }
    const petOperationIds = items
      .filter(
        (i) => doomed.has(i.operation.clientOperationId) && i.operation.entity === "pet_draft",
      )
      .map((i) => i.operation.clientOperationId);
    const keep = items.filter((i) => !doomed.has(i.operation.clientOperationId));
    items.length = 0;
    items.push(...keep);
    result = { kind: "discarded", count: doomed.size, petOperationIds };
  });
  if ((result as DiscardResult).kind === "discarded") notifyQueued();
  return result;
}

/** Removes one scope's queue entirely. Only for device revocation and tests. */
export async function purge(scope: StaffScope = workScope()): Promise<void> {
  await mutate(scope, (items) => {
    items.length = 0;
  });
  problems.delete(scopeId(scope));
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

const ownerRefOf = (op: SyncOperation): string | undefined =>
  (op as { ownerClientOperationId?: string }).ownerClientOperationId;

export interface Selection {
  batch: QueueItem[];
  /** Items not sent because their parent is not settled: id → reason. */
  waiting: Map<string, ItemReason>;
  /** Items that fail local validation: never sent. */
  invalid: QueueItem[];
}

/**
 * What to send now, in capture order.
 *
 * A child (a pet or location naming its household's operation) goes only once
 * that household has a receipt, or in the same batch right after it. A parent
 * still pending, backing off, in flight or awaiting a receipt holds its child
 * back without spending the child's attempts; a parent that needs attention
 * marks the child `parent_rejected`, kept and recoverable, not dropped.
 */
export function selectDue(
  items: QueueItem[],
  now: number,
  options: {
    /**
     * Items whose retry wait may be skipped (Sync now, or the server just took
     * something). Everything else about sendability still applies.
     */
    skipWait?: (item: QueueItem) => boolean;
  } = {},
): Selection {
  const byId = new Map(items.map((i) => [i.operation.clientOperationId, i]));
  const chosen = new Set<string>();
  const batch: QueueItem[] = [];
  const waiting = new Map<string, ItemReason>();
  const invalid: QueueItem[] = [];

  const sendable = (i: QueueItem) =>
    (i.state === "pending" || i.state === "failed") &&
    !i.needsAttention &&
    !i.inFlight &&
    i.reason !== "awaiting_receipt" &&
    (i.nextAttemptAt <= now || options.skipWait?.(i) === true);

  // An isolated item goes alone, to find which one a refused batch choked on.
  const isolated = items.find((i) => i.isolate && sendable(i));
  const candidates = isolated ? [isolated] : items;

  // A child of a household that needs attention is marked, whatever its backoff.
  for (const item of items) {
    const parentId = ownerRefOf(item.operation);
    const parent = parentId ? byId.get(parentId) : undefined;
    if (
      parent?.needsAttention &&
      (item.state === "pending" || item.state === "failed") &&
      !item.needsAttention &&
      !item.inFlight
    ) {
      waiting.set(item.operation.clientOperationId, "parent_rejected");
    }
  }

  /*
    Changes to one register record go strictly in order. Each was based on the
    version the change before it will produce (`queueRecordChange`), so a later
    one sent while an earlier one waits — backing off, isolated, or not yet
    confirmed — would be refused as stale for good. A later change waits, at no
    cost in attempts; if an earlier one is refused, the later ones are marked:
    they were based on a version that will never exist.
  */
  const earlierFor = (item: QueueItem): QueueItem | undefined => {
    const target = recordTargetOf(item.operation);
    if (!target) return undefined;
    let earlier: QueueItem | undefined;
    for (const other of items) {
      if (other === item) break;
      const t = recordTargetOf(other.operation);
      if (
        t?.kind === target.kind &&
        t.id === target.id &&
        other.state !== "synced" &&
        !other.correctedBy
      ) {
        earlier = other;
      }
    }
    return earlier;
  };
  for (const item of items) {
    const earlier = earlierFor(item);
    if (
      earlier &&
      (earlier.needsAttention ||
        waiting.get(earlier.operation.clientOperationId) === "earlier_change_rejected") &&
      (item.state === "pending" || item.state === "failed") &&
      !item.needsAttention &&
      !item.inFlight
    ) {
      waiting.set(item.operation.clientOperationId, "earlier_change_rejected");
    }
  }

  for (const item of candidates) {
    if (batch.length >= MAX_BATCH) break;
    if (waiting.has(item.operation.clientOperationId)) continue;
    // Checked before its own backoff, so the Queue says what it is really waiting for.
    const earlier = earlierFor(item);
    if (
      earlier &&
      !chosen.has(earlier.operation.clientOperationId) &&
      (item.state === "pending" || item.state === "failed") &&
      !item.needsAttention &&
      !item.inFlight
    ) {
      waiting.set(item.operation.clientOperationId, "waiting_earlier_change");
      continue;
    }
    if (!sendable(item)) continue;
    if (!isolated && item.isolate) continue;
    if (!syncOperationSchema.safeParse(item.operation).success) {
      invalid.push(item);
      continue;
    }
    const parentId = ownerRefOf(item.operation);
    if (parentId) {
      const parent = byId.get(parentId);
      if (parent && parent.state !== "synced" && !chosen.has(parentId)) {
        waiting.set(
          item.operation.clientOperationId,
          parent.needsAttention ? "parent_rejected" : "waiting_parent",
        );
        continue;
      }
    }
    chosen.add(item.operation.clientOperationId);
    batch.push(item);
  }
  return { batch, waiting, invalid };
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
  /** Request ids dispatched in this drain, for the sync-run log. */
  requests: string[];
  /** A refused batch was split: send its items one by one straight away. */
  retryNow?: boolean;
}

const EMPTY_DRAIN: DrainResult = {
  attempted: 0,
  applied: 0,
  duplicate: 0,
  rejected: 0,
  failed: 0,
  offline: false,
  requests: [],
};

export interface DrainOptions {
  scope?: StaffScope;
  baseUrl: string;
  role: UserRole;
  timeoutMs?: number;
  /** Real credential when signed in; the dev role header is used otherwise. */
  accessToken?: string | null;
  /**
   * A signed-in scope must send with a credential. When the token is missing
   * (expired and the refresh could not run) nothing is dispatched and no
   * attempt is spent: the work waits, `waiting_credentials`.
   */
  requireCredential?: boolean;
  timing?: RequestTiming;
  /** Who is signed in. Kept for callers; the scope is what binds. */
  profileId?: string | null;
  /**
   * Sync now: send every waiting item at once instead of waiting out its retry
   * time. Only waits that came from a lost connection or a server failure are
   * skipped. See `mayRetryNow`.
   */
  retryNow?: boolean;
}

/**
 * Whether an item's retry wait may be skipped in a drain that has already sent
 * the requests `sentThisDrain`.
 *
 * The wait after a lost connection, a timeout or a server failure only spaces
 * out attempts nobody is watching. When a person presses Sync now, or the
 * server has just accepted something (so it is reachable again), waiting it out
 * leaves records sitting for up to a minute for no reason.
 *
 * Never skipped:
 *   * a wait the server asked for (429 / Retry-After): while ANY item is under
 *     one, no wait is skipped at all, so the phone does not keep knocking;
 *   * an item already tried in this drain: a server that is still down is
 *     asked once per drain, not in a loop.
 * Refused items need attention and are never sendable, so they are unaffected.
 */
export function mayRetryNow(
  items: readonly QueueItem[],
  now: number,
  sentThisDrain: ReadonlySet<string>,
): (item: QueueItem) => boolean {
  const toldToWait = items.some((i) => i.reason === "rate_limited" && i.nextAttemptAt > now);
  if (toldToWait) return () => false;
  return (item) => {
    if (item.reason === "rate_limited") return false;
    const last = item.attemptLog[item.attemptLog.length - 1];
    return !last || !sentThisDrain.has(last.requestId);
  };
}

/** One drain per scope. A trigger during a drain joins it and asks for one more pass. */
const running = new Map<
  string,
  { promise: Promise<DrainResult>; again: boolean; retryNow: boolean }
>();

export function drainInProgress(scope: StaffScope = workScope()): boolean {
  return running.has(scopeId(scope));
}

export async function drain(options: DrainOptions): Promise<DrainResult> {
  const scope = options.scope ?? workScope();
  const id = scopeId(scope);
  const existing = running.get(id);
  if (existing) {
    existing.again = true;
    if (options.retryNow) existing.retryNow = true;
    return existing.promise;
  }
  const entry = {
    promise: Promise.resolve(EMPTY_DRAIN),
    again: false,
    retryNow: options.retryNow === true,
  };
  entry.promise = (async () => {
    const total: DrainResult = { ...EMPTY_DRAIN, requests: [] };
    try {
      // Bounded: a few passes pick up work captured during the drain and
      // children whose parents just landed, without looping for ever.
      for (let pass = 0; pass < MAX_BATCH + 6; pass++) {
        entry.again = false;
        // Sync now, or the server just took something: the rest need not wait.
        const skipWaits = entry.retryNow || total.applied + total.duplicate > 0;
        const result = await drainOnce(scope, options, skipWaits ? new Set(total.requests) : null);
        total.attempted += result.attempted;
        total.applied += result.applied;
        total.duplicate += result.duplicate;
        total.rejected += result.rejected;
        total.failed += result.failed;
        total.offline ||= result.offline;
        total.requests.push(...result.requests);
        const progressed = result.applied + result.duplicate > 0 || result.retryNow === true;
        if (result.offline || result.attempted === 0) {
          if (!entry.again) break;
        } else if (!progressed && !entry.again) break;
      }
    } finally {
      running.delete(id);
    }
    return total;
  })();
  running.set(id, entry);
  return entry.promise;
}

function base(url: string): string {
  return url.replace(/\/$/, "");
}

async function drainOnce(
  scope: StaffScope,
  options: DrainOptions,
  /** Set when retry waits may be skipped: the requests this drain already sent. See `mayRetryNow`. */
  skipWaitsExcept: ReadonlySet<string> | null,
): Promise<DrainResult> {
  const signedIn = scope.profileId !== GUEST_PROFILE;
  const requireCredential = options.requireCredential ?? signedIn;

  // Receipts first: a duplicate with no persistence time is not yet Synced.
  if (!requireCredential || options.accessToken) await reconcileReceipts(scope, options);

  const now = Date.now();
  let selection: Selection = { batch: [], waiting: new Map(), invalid: [] };
  const requestId = randomUUID();
  const startedAt = new Date().toISOString();
  const credentialMissing = requireCredential && !options.accessToken;

  await mutate(scope, (items) => {
    selection = selectDue(
      items,
      now,
      skipWaitsExcept ? { skipWait: mayRetryNow(items, now, skipWaitsExcept) } : {},
    );
    for (const item of items) {
      const id = item.operation.clientOperationId;
      const wait = selection.waiting.get(id);
      if (wait) {
        if (wait === "parent_rejected") {
          const parentId = ownerRefOf(item.operation);
          const parent = parentId
            ? items.find((candidate) => candidate.operation.clientOperationId === parentId)
            : undefined;
          item.state = "failed";
          item.needsAttention = true;
          item.lastError =
            parent?.reason === "forbidden"
              ? `${parent.lastError ?? REGISTRATION_FORBIDDEN_MESSAGE} Discard the household in the Queue, or ask Veterinary Staff to register it.`
              : "Its household could not be registered. Correct or discard the household first.";
        } else if (wait === "earlier_change_rejected") {
          item.state = "failed";
          item.needsAttention = true;
          item.lastError =
            "An earlier change to this record was refused, so this one was based on a version that does not exist. Discard it and make the change again with a signal.";
        } else if (item.state !== "failed") {
          item.state = "pending";
        }
        item.reason = wait;
      }
    }
    for (const bad of selection.invalid) {
      const item = items.find(
        (i) => i.operation.clientOperationId === bad.operation.clientOperationId,
      );
      if (!item) continue;
      item.state = "failed";
      item.needsAttention = true;
      item.reason = "invalid_payload";
      // A waiting animal with no Male or Female sex (saved before "Unknown" was
      // removed) goes to Fix and resend with the sex to choose, not a generic message.
      const op = bad.operation;
      const sexMissing =
        op.entity === "pet_draft" && !isPetSexChoice((op.payload as { sex?: unknown }).sex);
      item.lastError = sexMissing
        ? `${PET_SEX_CHOICE_MESSAGE} Correct it and resend.`
        : "This capture is incomplete or damaged. Correct it or discard it.";
    }
    if (credentialMissing) {
      for (const sel of selection.batch) {
        const item = items.find(
          (i) => i.operation.clientOperationId === sel.operation.clientOperationId,
        );
        if (item && item.state !== "failed") item.state = "pending";
        if (item) item.reason = "waiting_credentials";
      }
      return;
    }
    // The dispatch: attempts counted and written before the request leaves.
    const ids = new Set(selection.batch.map((i) => i.operation.clientOperationId));
    for (const item of items) {
      if (!ids.has(item.operation.clientOperationId)) continue;
      item.attempts += 1;
      item.state = "syncing";
      delete item.reason;
      item.inFlight = { requestId, startedAt };
      item.attemptLog = [...item.attemptLog, { requestId, startedAt }].slice(-MAX_ATTEMPT_LOG);
    }
  });

  const due = selection.batch;
  if (credentialMissing || due.length === 0) return { ...EMPTY_DRAIN, requests: [] };

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  let outcomes: SyncOperationOutcome[] | null = null;
  let served: Response | undefined;
  let failure: { reason: ItemReason; message: string; retryAfterMs?: number } | null = null;
  let offline = false;

  try {
    options.timing?.start();
    const response = await fetch(`${base(options.baseUrl)}${SYNC_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify({ operations: due.map((i) => i.operation) }),
      signal: controller.signal,
    });
    served = response;
    if (response.ok) {
      const body = (await response.json()) as { outcomes?: unknown };
      outcomes = Array.isArray(body?.outcomes) ? (body.outcomes as SyncOperationOutcome[]) : [];
    } else if (response.status === 401 || response.status === 403) {
      failure = { reason: "waiting_credentials", message: "Sign in again to send this." };
    } else if (response.status === 429) {
      const seconds = Number(response.headers?.get?.("retry-after"));
      failure = {
        reason: "rate_limited",
        message: "The server asked this phone to wait before sending more.",
        retryAfterMs: Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined,
      };
    } else if (response.status === 400 || response.status === 422) {
      failure = { reason: "batch_refused", message: "The server refused the batch." };
    } else {
      failure = { reason: "server_error", message: `Server responded ${response.status}.` };
    }
  } catch {
    offline = true;
    failure = {
      reason: "uncertain",
      message: "Could not reach the server, or the answer was lost.",
    };
  } finally {
    let split: ServerSplit | null = null;
    try {
      split = parseServerTiming(served?.headers?.get?.("server-timing"));
    } catch {
      split = null;
    }
    options.timing?.end(split);
    clearTimeout(timeout);
  }

  const receivedAt = new Date().toISOString();
  const receivedMono = monoNow();
  const result: DrainResult = { ...EMPTY_DRAIN, attempted: due.length, requests: [requestId] };
  const dueIds = new Set(due.map((i) => i.operation.clientOperationId));
  const byId = new Map<string, SyncOperationOutcome>();
  if (outcomes) {
    outcomes.forEach((o, position) => {
      const index = typeof o?.index === "number" ? o.index : position;
      const key = o?.clientOperationId ?? due[index]?.operation.clientOperationId;
      if (key) byId.set(key, o);
    });
  }

  await mutate(scope, (current) => {
    const stamp = new Date().toISOString();
    for (const item of current) {
      const id = item.operation.clientOperationId;
      if (!dueIds.has(id)) continue;
      // Only this request's claim is cleared; a newer dispatch is left alone.
      if (item.inFlight?.requestId === requestId) delete item.inFlight;
      const attempt = item.attemptLog.find((a) => a.requestId === requestId);
      if (attempt) attempt.finishedAt = receivedAt;

      // Settled stays settled: a late answer cannot undo a receipt.
      if (item.state === "synced") continue;

      if (failure) {
        if (attempt) attempt.result = offline ? "network" : "http";
        applyFailure(item, failure, due.length);
        result.failed += 1;
        continue;
      }

      const outcome = byId.get(id);
      if (!outcome) {
        if (attempt) attempt.result = "failed";
        item.state = "failed";
        item.reason = "uncertain";
        item.lastError = "The server's answer did not mention this item.";
        item.nextAttemptAt = Date.now() + retryDelayMs(item.attempts, id);
        result.failed += 1;
        continue;
      }
      if (attempt) attempt.result = outcome.status;
      applyOutcome(item, outcome, scope, { iso: receivedAt, mono: receivedMono }, stamp, result);
    }
  });

  result.offline = offline;
  result.retryNow = failure?.reason === "batch_refused" && due.length > 1;
  return result;
}

function applyFailure(
  item: QueueItem,
  failure: { reason: ItemReason; message: string; retryAfterMs?: number },
  batchSize: number,
): void {
  const id = item.operation.clientOperationId;
  if (failure.reason === "batch_refused") {
    if (batchSize > 1) {
      // Send each alone next, so one bad item cannot hold the rest.
      item.state = "pending";
      item.reason = "batch_refused";
      item.isolate = true;
      item.nextAttemptAt = 0;
    } else {
      item.state = "failed";
      item.needsAttention = true;
      item.reason = "invalid_payload";
      item.lastError = "The server refused this capture as invalid. Correct it or discard it.";
      delete item.isolate;
    }
    return;
  }
  if (failure.reason === "waiting_credentials") {
    item.state = "pending";
    item.reason = "waiting_credentials";
    item.lastError = failure.message;
    item.nextAttemptAt = 0;
    return;
  }
  item.state = "failed";
  item.reason = failure.reason;
  item.lastError = failure.message;
  item.nextAttemptAt = Date.now() + (failure.retryAfterMs ?? retryDelayMs(item.attempts, id));
}

function applyOutcome(
  item: QueueItem,
  outcome: SyncOperationOutcome,
  scope: StaffScope,
  received: { iso: string; mono: MonoStamp },
  stamp: string,
  result: DrainResult,
): void {
  const id = item.operation.clientOperationId;
  if (outcome.status === "applied" || outcome.status === "duplicate") {
    const signedIn = scope.profileId !== GUEST_PROFILE;
    if (signedIn && outcome.profileId && outcome.profileId !== scope.profileId) {
      item.state = "failed";
      item.needsAttention = true;
      item.reason = "receipt_scope_mismatch";
      item.lastError = "The server's receipt named a different account. Report this to the office.";
      result.rejected += 1;
      return;
    }
    item.entityId = outcome.entityId;
    delete item.isolate;
    if (outcome.status === "duplicate" && !outcome.persistedAt) {
      // No durable evidence of when it was stored: look the receipt up first.
      item.state = "syncing";
      item.reason = "awaiting_receipt";
      item.nextAttemptAt = 0;
      result.duplicate += 1;
      return;
    }
    item.state = "synced";
    delete item.reason;
    delete item.lastError;
    delete item.needsAttention;
    item.receipt = {
      entityId: outcome.entityId,
      persistedAt: outcome.persistedAt ?? null,
      status: outcome.status,
      profileId: outcome.profileId ?? null,
      evidence: "response",
    };
    item.cloudAckReceivedAt = received.iso;
    item.cloudAckMono = received.mono;
    item.reconciledAt = stamp;
    if (typeof outcome.version === "number") item.recordVersion = outcome.version;
    // A scan identified later by the server, projected for this account.
    if (outcome.identification) item.identification = outcome.identification;
    if (outcome.status === "applied") result.applied += 1;
    else result.duplicate += 1;
    return;
  }
  if (outcome.status === "rejected") {
    item.state = "failed";
    item.needsAttention = true;
    item.reason = (outcome.reasonCode as ItemReason | undefined) ?? "invalid_payload";
    item.lastError = outcome.reason;
    // A stale edit: what the register holds now, so the Queue can say so.
    if (typeof outcome.currentVersion === "number") item.currentVersion = outcome.currentVersion;
    delete item.isolate;
    result.rejected += 1;
    return;
  }
  // failed: retryable
  const failed = outcome as Extract<SyncOperationOutcome, { status: "failed" }>;
  const code = failed.reasonCode;
  item.lastError = failed.reason;
  if (code === "parent_pending" || code === "parent_retryable") {
    item.state = "pending";
    item.reason = "waiting_parent";
    item.nextAttemptAt = Date.now() + retryDelayMs(0, id);
  } else {
    item.state = "failed";
    item.reason = code === "rate_limited" ? "rate_limited" : "server_error";
    item.nextAttemptAt = Date.now() + retryDelayMs(item.attempts, id);
  }
  result.failed += 1;
}

/**
 * Look up receipts for duplicates that came back without a persistence time.
 * A server without the lookup leaves them waiting; nothing is marked Synced
 * without evidence.
 */
async function reconcileReceipts(scope: StaffScope, options: DrainOptions): Promise<void> {
  const items = await readItems(scope);
  const wanted = items
    .filter((i) => i.state === "syncing" && i.reason === "awaiting_receipt" && !i.inFlight)
    .slice(0, MAX_BATCH)
    .map((i) => i.operation.clientOperationId);
  if (wanted.length === 0) return;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 15_000);
  let receipts: SyncReceipt[] = [];
  try {
    const response = await fetch(`${base(options.baseUrl)}${SYNC_RECEIPTS_PATH}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...identityHeaders(options) },
      body: JSON.stringify({ clientOperationIds: wanted }),
      signal: controller.signal,
    });
    if (!response.ok) return;
    const body = (await response.json()) as { receipts?: unknown };
    receipts = Array.isArray(body?.receipts) ? (body.receipts as SyncReceipt[]) : [];
  } catch {
    return;
  } finally {
    clearTimeout(timeout);
  }
  const receivedAt = new Date().toISOString();
  const receivedMono = monoNow();
  const byId = new Map(receipts.map((r) => [r.clientOperationId, r]));
  await mutate(scope, (current) => {
    const stamp = new Date().toISOString();
    for (const item of current) {
      const receipt = byId.get(item.operation.clientOperationId);
      if (!receipt || item.state === "synced" || item.reason !== "awaiting_receipt") continue;
      if (receipt.status === "applied") {
        item.state = "synced";
        delete item.reason;
        item.entityId = receipt.entityId;
        item.receipt = {
          entityId: receipt.entityId,
          persistedAt: receipt.persistedAt,
          status: "duplicate",
          profileId: scope.profileId === GUEST_PROFILE ? null : scope.profileId,
          evidence: "lookup",
        };
        item.cloudAckReceivedAt = receivedAt;
        item.cloudAckMono = receivedMono;
        item.reconciledAt = stamp;
      } else {
        // The server holds no such operation: send it again under the same id.
        item.state = "pending";
        item.reason = "uncertain";
        item.nextAttemptAt = 0;
      }
    }
  });
}

/** For tests and the Queue screen: the stored list, read once. */
export async function storedItems(scope: StaffScope = workScope()): Promise<QueueItem[]> {
  const read = await vaultRead<QueueItem[]>(scope, NAME);
  return read.kind === "ok" ? read.value : [];
}
