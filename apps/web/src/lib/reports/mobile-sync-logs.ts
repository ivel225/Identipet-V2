import "server-only";
import type { SyncLogEntry } from "@identipet/domain";
import { DATA_SOURCE } from "@/lib/data/source";
import { createClient } from "@/lib/supabase/server";

export const MOBILE_SYNC_LOG_COLUMNS = [
  "log_kind",
  "entry_id",
  "entity",
  "status",
  "run_created_at",
  "local_saved_at",
  "queued_at",
  "network_restored_at",
  "sync_started_at",
  "latest_attempt_started_at",
  "latest_attempt_finished_at",
  "sync_finished_at",
  "cloud_ack_at",
  "persisted_at",
  "attempt_count",
  "backlog_count",
  "confirmed_count",
  "reconnect_delay_ms",
  "delay_quality",
  "uploaded_at",
] as const;

type ExportRow = Partial<Record<(typeof MOBILE_SYNC_LOG_COLUMNS)[number], string | number | null>>;
const fixtures = new Map<string, ExportRow>();

export async function recordMobileSyncLogs(entries: SyncLogEntry[], profileId: string) {
  if (DATA_SOURCE === "fixtures") {
    const now = new Date().toISOString();
    for (const entry of entries) {
      const id = `${profileId}:${entry.log_kind}:${entry.entry_id}`;
      fixtures.set(id, { ...entry, uploaded_at: fixtures.get(id)?.uploaded_at ?? now });
    }
    return entries.length;
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_mobile_sync_logs", { p_entries: entries });
  if (error || data !== entries.length) throw new Error("Sync log upload failed.");
  return data as number;
}

export async function listMobileSyncLogs(): Promise<unknown[][]> {
  if (DATA_SOURCE === "fixtures") {
    return Array.from(fixtures.values(), (row) => MOBILE_SYNC_LOG_COLUMNS.map((key) => row[key]));
  }

  const supabase = await createClient();
  const { data: latest, error: latestError } = await supabase
    .from("mobile_sync_logs")
    .select("log_id")
    .order("log_id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latestError) throw new Error("Sync log export failed.");
  if (!latest) return [];

  const rows: unknown[][] = [];
  const pageSize = 500;
  let after = 0;
  while (after < latest.log_id) {
    const { data, error } = await supabase
      .from("mobile_sync_logs")
      .select(`log_id,${MOBILE_SYNC_LOG_COLUMNS.join(",")}`)
      .gt("log_id", after)
      .lte("log_id", latest.log_id)
      .order("log_id")
      .limit(pageSize)
      .returns<(ExportRow & { log_id: number })[]>();
    if (error) throw new Error("Sync log export failed.");
    for (const row of data) rows.push(MOBILE_SYNC_LOG_COLUMNS.map((key) => row[key]));
    if (data.length < pageSize) break;
    after = data[data.length - 1]!.log_id;
  }
  return rows;
}
