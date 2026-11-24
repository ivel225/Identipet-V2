import { z } from "zod";

export const SYNC_LOG_BATCH_SIZE = 50;
export const SYNC_LOG_PATH = "/api/sync-logs";

export const SYNC_LOG_ENTITIES = [
  "owner_draft",
  "pet_draft",
  "scan_event",
  "owner_update",
  "pet_update",
  "owner_archive",
  "pet_archive",
] as const;

const instant = z.iso.datetime({ offset: true }).nullable();
const count = z.number().int().nonnegative().max(2_147_483_647);
const logId = z.uuid();

const runLog = z.strictObject({
  entry_id: logId,
  log_kind: z.literal("run"),
  status: z.enum(["open", "complete", "nothing_to_sync", "incomplete"]),
  run_created_at: instant.unwrap(),
  network_restored_at: instant,
  sync_started_at: instant,
  sync_finished_at: instant,
  cloud_ack_at: instant,
  attempt_count: count.nullable(),
  backlog_count: count,
  confirmed_count: count.nullable(),
  reconnect_delay_ms: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  delay_quality: z.enum(["measured", "estimated", "unavailable"]).nullable(),
});

const operationLog = z.strictObject({
  entry_id: logId,
  log_kind: z.literal("operation"),
  entity: z.enum(SYNC_LOG_ENTITIES),
  status: z.enum(["pending", "syncing", "synced", "failed"]),
  local_saved_at: instant,
  queued_at: instant,
  latest_attempt_started_at: instant,
  latest_attempt_finished_at: instant,
  sync_finished_at: instant,
  cloud_ack_at: instant,
  persisted_at: instant,
  attempt_count: count,
});

export const syncLogEntrySchema = z.discriminatedUnion("log_kind", [runLog, operationLog]);
export type SyncLogEntry = z.infer<typeof syncLogEntrySchema>;
export type SyncOperationLog = z.infer<typeof operationLog>;

export const syncLogUploadSchema = z.strictObject({
  entries: z
    .array(syncLogEntrySchema)
    .min(1)
    .max(SYNC_LOG_BATCH_SIZE)
    .refine((entries) => {
      const keys = entries.map((entry) => `${entry.log_kind}:${entry.entry_id}`);
      return new Set(keys).size === keys.length;
    }),
});

export const syncLogUploadResponseSchema = z.strictObject({ received: count });
