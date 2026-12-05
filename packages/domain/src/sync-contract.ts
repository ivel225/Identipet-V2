import { z } from "zod";
import { petSexChoiceSchema } from "./pet-sex";
import type { ScanResolution } from "./scan-contract";
import {
  archiveSchema,
  householdLocationSchema,
  ownerInputSchema,
  petInputSchema,
} from "./schemas";

/**
 * The offline sync contract.
 *
 * Field staff capture registrations with no signal and the device sends them
 * later. Everything here exists to make that safe, and the whole design turns
 * on one rule:
 *
 *   A retry must never create a second record.
 *
 * That is not a nicety. A phone on a bad network cannot tell "the request
 * never arrived" from "the reply never came back", so it MUST retry, and it
 * will sometimes retry a request the server already applied. This version of
 * Next.js makes it sharper still: with experimental.useOffline it re-sends a
 * failed Server Action automatically, with no application code involved.
 *
 * The defence is `clientOperationId` — generated on the device BEFORE the
 * first attempt and reused for every retry of that same intent. The server
 * stores it and, on seeing it again, returns the original outcome instead of
 * doing the work twice. This mirrors the UNIQUE constraint on
 * sync_operations.client_operation_id in migration 003.
 */

export const SYNC_PATH = "/api/sync";
export const SYNC_RECEIPTS_PATH = "/api/sync/receipts";

/** What kinds of work a device may queue offline. */
export const syncEntitySchema = z.enum([
  "owner_draft",
  "pet_draft",
  "household_location",
  "scan_event",
  "pet_update",
  "owner_update",
  "pet_archive",
  "owner_archive",
]);
export type SyncEntity = z.infer<typeof syncEntitySchema>;

const capturedAtSchema = z.number().int().nonnegative().max(8_640_000_000_000_000);

export const unresolvedOfflineScanPayloadSchema = z.strictObject({
  method: z.literal("nfc"),
  outcome: z.literal("unresolved_offline"),
  tokenDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});

export const offlineScanPayloadSchema = z.discriminatedUnion("outcome", [
  unresolvedOfflineScanPayloadSchema,
  z.strictObject({ method: z.literal("nfc"), outcome: z.literal("malformed") }),
]);

export const petUpdatePayloadSchema = z
  .strictObject({
    name: petInputSchema.shape.name.optional(),
    species: petInputSchema.shape.species.optional(),
    // Optional because a field change sends only what changed, but when it is
    // sent it must be Male or Female: a change cannot set a pet to "unknown".
    sex: petSexChoiceSchema.optional(),
    breed: petInputSchema.shape.breed.optional(),
    color: petInputSchema.shape.color.optional(),
    distinguishingMarks: petInputSchema.shape.distinguishingMarks.optional(),
  })
  .refine((payload) => Object.values(payload).some((value) => value !== undefined), {
    message: "Send at least one animal field.",
  });

export const ownerUpdatePayloadSchema = z
  .strictObject({
    firstName: ownerInputSchema.shape.firstName.optional(),
    middleName: ownerInputSchema.shape.middleName.optional(),
    lastName: ownerInputSchema.shape.lastName.optional(),
    barangayId: ownerInputSchema.shape.barangayId.optional(),
  })
  .refine((payload) => Object.values(payload).some((value) => value !== undefined), {
    message: "Send at least one household field.",
  });

export const archivePayloadSchema = z.strictObject({
  reason: archiveSchema.shape.reason.optional(),
});

const recordOperation = {
  clientOperationId: z.uuid(),
  capturedAt: capturedAtSchema,
  baseVersion: z.number().int().min(1).max(2_147_483_647),
};

export const syncOperationSchema = z
  .discriminatedUnion("entity", [
    z.strictObject({
      ...recordOperation,
      entity: z.literal("pet_update"),
      petId: z.uuid(),
      payload: petUpdatePayloadSchema,
    }),
    z.strictObject({
      ...recordOperation,
      entity: z.literal("owner_update"),
      ownerId: z.uuid(),
      payload: ownerUpdatePayloadSchema,
    }),
    z.strictObject({
      ...recordOperation,
      entity: z.literal("pet_archive"),
      petId: z.uuid(),
      payload: archivePayloadSchema,
    }),
    z.strictObject({
      ...recordOperation,
      entity: z.literal("owner_archive"),
      ownerId: z.uuid(),
      payload: archivePayloadSchema,
    }),
    z.strictObject({
      clientOperationId: z.uuid(),
      entity: z.literal("scan_event"),
      capturedAt: capturedAtSchema,
      payload: offlineScanPayloadSchema,
    }),
    z.object({
      clientOperationId: z.uuid(),
      entity: z.literal("owner_draft"),
      /** Milliseconds since epoch, set on the device when the draft was captured. */
      capturedAt: capturedAtSchema,
      payload: ownerInputSchema,
    }),
    z.object({
      clientOperationId: z.uuid(),
      entity: z.literal("pet_draft"),
      capturedAt: capturedAtSchema,
      /*
      Offline, a pet's owner may not have a server id yet.

      A household captured in the field gets its id only when the sync response
      comes back, so an animal captured minutes later in the same visit has
      nothing to point at. Requiring `payload.ownerId` meant field staff could
      register a household offline but none of its animals — the exact
      situation the offline mode exists for.

      `ownerClientOperationId` names the owner_draft operation that creates the
      household instead. The server resolves it against the operations it has
      already recorded, so it works whether that owner_draft is earlier in this
      same batch or was applied in a batch days ago. `payload.ownerId` stays the
      path for an owner that already exists.

      Exactly one of the two must be supplied, checked below rather than left
      to the server to discover.
    */
      ownerClientOperationId: z.uuid().optional(),
      payload: petInputSchema.partial({ ownerId: true }),
    }),
    z.object({
      clientOperationId: z.uuid(),
      entity: z.literal("household_location"),
      capturedAt: capturedAtSchema,
      /*
        The household this point belongs to, by the same two routes a pet uses.

        `ownerId` and `ownerClientOperationId` sit on the OPERATION here rather
        than in the payload, because `householdLocationSchema` is also the web
        form's schema and the web form already knows which household it is
        editing. Putting an owner reference inside it would add a field the
        form must invent a value for.
      */
      ownerId: z.uuid().optional(),
      ownerClientOperationId: z.uuid().optional(),
      payload: householdLocationSchema,
    }),
  ])
  .superRefine((operation, ctx) => {
    if (operation.entity !== "pet_draft" && operation.entity !== "household_location") return;

    /*
      Exactly one owner reference. Both is ambiguous and neither is unusable,
      and settling either by a precedence rule would be a rule nobody
      remembers at the moment it matters.
    */
    const hasId =
      operation.entity === "pet_draft"
        ? Boolean(operation.payload.ownerId)
        : Boolean(operation.ownerId);
    const hasRef = Boolean(operation.ownerClientOperationId);

    if (hasId === hasRef) {
      const subject = operation.entity === "pet_draft" ? "A pet" : "A household location";
      ctx.addIssue({
        code: "custom",
        path: ["ownerClientOperationId"],
        message: hasId
          ? "Give either an owner id or the operation that creates the owner, not both."
          : `${subject} needs either an owner id or the operation that creates its owner.`,
      });
    }
  });

export type SyncOperation = z.infer<typeof syncOperationSchema>;
export type SyncRecordOperation = Extract<
  SyncOperation,
  { entity: "pet_update" | "owner_update" | "pet_archive" | "owner_archive" }
>;

/** Validate the envelope first, then parse each entry with syncOperationSchema. */
export const syncRequestSchema = z.object({
  operations: z.array(z.unknown()).min(1).max(50),
});

export type SyncRequest = z.infer<typeof syncRequestSchema>;

export const syncReceiptRequestSchema = z.object({
  clientOperationIds: z.array(z.uuid()).max(50),
});
export type SyncReceiptRequest = z.infer<typeof syncReceiptRequestSchema>;

export type SyncReceipt =
  | {
      clientOperationId: string;
      status: "applied";
      entityId: string;
      persistedAt: string;
      entity: SyncEntity;
      version?: number;
      identification?: ScanResolution;
    }
  | { clientOperationId: string; status: "not_found" };

export interface SyncReceiptResponse {
  /** Fixture backend only. Its receipts are process-local. */
  simulated?: true;
  receipts: SyncReceipt[];
}

export type SyncRetryableReasonCode =
  "parent_pending" | "parent_retryable" | "rate_limited" | "server_error";

/**
 * A queued registration refused after a role or permission change carries
 * status "rejected", reasonCode "forbidden", and REGISTRATION_FORBIDDEN_MESSAGE.
 * The device keeps it as a failed item that needs attention. The server does
 * not create a record or receipt for that refusal. Already committed
 * operations still return their original receipt on replay.
 */
export type SyncRejectedReasonCode =
  "invalid_payload" | "invalid_reference" | "forbidden" | "conflict";

export type SyncReasonCode = SyncRetryableReasonCode | SyncRejectedReasonCode;

interface AppliedOutcomeFields {
  entityId: string;
  persistedAt?: string;
  profileId?: string;
  version?: number;
  identification?: ScanResolution;
}

/** Optional receipt fields allow clients to read replies from pre-upgrade servers. */
export type SyncOperationOutcome = { clientOperationId: string; index?: number } & (
  | ({ status: "applied" } & AppliedOutcomeFields)
  | ({ status: "duplicate" } & AppliedOutcomeFields)
  | {
      status: "rejected";
      reason: string;
      reasonCode?: SyncRejectedReasonCode;
      currentVersion?: number;
      /**
       * For "invalid_payload": the payload fields that failed and why, keyed by
       * field name (e.g. `{ sex: ["Choose Male or Female."] }`), so the device
       * can point fix-and-resend at the field. Absent from older servers.
       */
      fieldErrors?: Record<string, string[]>;
    }
  | { status: "failed"; reason: string; reasonCode?: SyncRetryableReasonCode }
);

export interface SyncResponse {
  simulated?: true;
  outcomes: SyncOperationOutcome[];
}

/** An outcome the device must stop retrying on. */
export type TerminalOutcome = Extract<
  SyncOperationOutcome,
  { status: "applied" | "duplicate" | "rejected" }
>;

/**
 * Whether the device should stop retrying this operation.
 *
 * Declared as a type predicate rather than returning a plain boolean so
 * callers get narrowing for free: inside the true branch the outcome is known
 * to carry an entityId (or a rejection reason), and inside the false branch it
 * is known to be a retryable failure. Without the predicate every consumer has
 * to re-check `status` purely to satisfy the compiler, which invites someone
 * to reach for a cast instead.
 */
export function isTerminal(outcome: SyncOperationOutcome): outcome is TerminalOutcome {
  return (
    outcome.status === "applied" || outcome.status === "duplicate" || outcome.status === "rejected"
  );
}

/**
 * Backoff for a failed operation, in milliseconds.
 *
 * Exponential with a ceiling, plus deterministic jitter derived from the
 * operation id. Jitter matters because a whole barangay's worth of phones
 * regaining signal at once would otherwise retry in lockstep and hammer the
 * server in synchronised waves.
 */
export function retryDelayMs(attempt: number, clientOperationId: string): number {
  const base = Math.min(1000 * 2 ** Math.max(0, attempt), 60_000);
  // Derive 0..999ms of jitter from the id so it is stable across restarts
  // rather than random — the same operation always waits the same extra time.
  let hash = 0;
  for (let i = 0; i < clientOperationId.length; i++) {
    hash = (hash * 31 + clientOperationId.charCodeAt(i)) | 0;
  }
  return base + Math.abs(hash % 1000);
}

/** How the device reports its queue to the user. */
export type SyncStatusLabel = "online" | "offline" | "pending" | "syncing" | "conflict" | "failed";
