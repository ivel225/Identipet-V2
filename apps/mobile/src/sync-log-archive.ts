import { SYNC_LOG_ENTITIES, type SyncOperationLog } from "@identipet/domain";
import type { QueueItem } from "./outbox";
import type { StaffScope } from "./scope";
import { vaultRead, vaultWrite } from "./vault";

const ARCHIVE = "sync-log-archive.v1";
const MAX_ARCHIVED_OPERATIONS = 500;

export function syncOperationLog(item: QueueItem): SyncOperationLog | null {
  const entity = SYNC_LOG_ENTITIES.find((kind) => kind === item.operation.entity);
  if (!entity) return null;
  const latestAttempt = item.attemptLog.at(-1);

  return {
    entry_id: item.operation.clientOperationId,
    log_kind: "operation",
    entity,
    status: item.state,
    local_saved_at: item.localSavedAt,
    queued_at: item.queuedAt,
    latest_attempt_started_at: latestAttempt?.startedAt ?? null,
    latest_attempt_finished_at: latestAttempt?.finishedAt ?? null,
    sync_finished_at: item.reconciledAt ?? null,
    cloud_ack_at: item.cloudAckReceivedAt ?? null,
    persisted_at: item.receipt?.persistedAt ?? null,
    attempt_count: item.attempts,
  };
}

export async function readArchivedSyncOperations(scope: StaffScope): Promise<SyncOperationLog[]> {
  const archive = await vaultRead<SyncOperationLog[]>(scope, ARCHIVE);
  if (archive.kind === "unreadable") throw new Error("Stored sync logs could not be read.");
  return archive.kind === "ok" ? archive.value : [];
}

/** Called under the outbox’s local write lock before clearing completed work. */
export async function archiveSyncOperations(scope: StaffScope, items: QueueItem[]): Promise<void> {
  const entries = items.flatMap((item) => syncOperationLog(item) ?? []);
  if (!entries.length) return;

  const archive = new Map(
    (await readArchivedSyncOperations(scope)).map((entry) => [entry.entry_id, entry]),
  );
  for (const entry of entries) archive.set(entry.entry_id, entry);
  await vaultWrite(scope, ARCHIVE, Array.from(archive.values()).slice(-MAX_ARCHIVED_OPERATIONS));
}
