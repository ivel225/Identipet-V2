import { SYNC_LOG_BATCH_SIZE, type SyncLogEntry, type UserRole } from "@identipet/domain";
import { uploadSyncLogBatch } from "./api";
import { monoNow } from "./clock";
import { snapshot } from "./outbox";
import {
  activeScope,
  currentGeneration,
  isCurrentGeneration,
  sameScope,
  type StaffScope,
} from "./scope";
import { readArchivedSyncOperations, syncOperationLog } from "./sync-log-archive";
import { listRuns } from "./sync-runs";

export async function readSyncLogs(scope: StaffScope): Promise<SyncLogEntry[]> {
  const queue = await snapshot(scope);
  const [archive, runs] = await Promise.all([readArchivedSyncOperations(scope), listRuns(scope)]);
  if (queue.storageProblem) throw new Error(queue.storageProblem);

  const operations = new Map(archive.map((entry) => [entry.entry_id, entry]));
  for (const item of queue.items) {
    const entry = syncOperationLog(item);
    if (entry) operations.set(entry.entry_id, entry);
  }

  const runEntries: SyncLogEntry[] = runs.map((run) => {
    const members = run.members.map((id) => operations.get(id));
    const hasAllMembers = members.every((member) => member !== undefined);
    let attempts = run.closedCounts?.attempts ?? null;
    let confirmed = run.closedCounts?.confirmed ?? null;
    if (run.status !== "incomplete" && hasAllMembers) {
      attempts ??= members.reduce((sum, member) => sum + (member?.attempt_count ?? 0), 0);
      confirmed ??= members.filter(
        (member) => member?.status === "synced" && member.cloud_ack_at,
      ).length;
    }
    if (run.status === "complete") confirmed = run.members.length;

    return {
      entry_id: run.runId,
      log_kind: "run",
      status: run.status,
      run_created_at: run.createdAt,
      network_restored_at: run.networkRestoredAt,
      sync_started_at: run.syncStartedAt,
      sync_finished_at: run.syncFinishedAt,
      cloud_ack_at: run.lastAckAt,
      attempt_count: attempts,
      backlog_count: run.members.length,
      confirmed_count: confirmed,
      reconnect_delay_ms: run.delayMs,
      delay_quality: run.quality,
    };
  });

  return [...runEntries, ...operations.values()];
}

const RETRY_DELAY_MS = 60_000;

interface UploadState {
  generation: number;
  acknowledged: Map<string, string>;
  inFlight?: Promise<number>;
  retryAt: number;
}

let uploadState: UploadState | undefined;

export function sendSyncLogs(
  scope: StaffScope,
  role: UserRole,
  accessToken: string,
): Promise<number> {
  const generation = currentGeneration();
  if (!accessToken || !sameScope(scope, activeScope()))
    return Promise.reject(new Error("Sign in to send sync logs."));
  if (uploadState?.generation !== generation) {
    uploadState = { generation, acknowledged: new Map(), retryAt: 0 };
  }
  const state = uploadState;
  if (state.inFlight) return state.inFlight;
  if (monoNow().at < state.retryAt) return Promise.resolve(0);

  state.inFlight = (async () => {
    const logs = (await readSyncLogs(scope)).map((entry) => ({
      entry,
      key: `${entry.log_kind}:${entry.entry_id}`,
      version: JSON.stringify(entry),
    }));
    const keys = new Set(logs.map((log) => log.key));
    for (const key of state.acknowledged.keys()) {
      if (!keys.has(key)) state.acknowledged.delete(key);
    }
    const changed = logs.filter((log) => state.acknowledged.get(log.key) !== log.version);

    for (let offset = 0; offset < changed.length; offset += SYNC_LOG_BATCH_SIZE) {
      if (!isCurrentGeneration(generation)) return 0;
      const batch = changed.slice(offset, offset + SYNC_LOG_BATCH_SIZE);
      const result = await uploadSyncLogBatch(
        batch.map((log) => log.entry),
        { baseUrl: scope.deployment, role, accessToken },
      );
      if (!isCurrentGeneration(generation)) throw new Error("Sign in to send sync logs.");
      if (result.kind !== "ok") throw new Error(result.message);
      for (const log of batch) state.acknowledged.set(log.key, log.version);
    }
    return changed.length;
  })()
    .catch((error: unknown) => {
      state.retryAt = monoNow().at + RETRY_DELAY_MS;
      throw error;
    })
    .finally(() => {
      state.inFlight = undefined;
    });
  return state.inFlight;
}
