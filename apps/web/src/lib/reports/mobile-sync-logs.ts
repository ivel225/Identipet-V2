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

const MAX_EXPORT_ROWS = 10_000;

export class SyncLogExportTooLarge extends Error {
  constructor() {
    super(
      "More than 10,000 sync log entries match. Use from and to UTC dates to export a shorter period.",
    );
  }
}

interface SyncLogExportRange {
  from?: string;
  to?: string;
}

export async function listMobileSyncLogs({ from, to }: SyncLogExportRange): Promise<unknown[][]> {
  const fromInstant = from ? from + "T00:00:00.000Z" : undefined;
  const toInstant = to ? to + "T00:00:00.000Z" : undefined;
  if (DATA_SOURCE === "fixtures") {
    const rows: unknown[][] = [];
    for (const row of fixtures.values()) {
      const uploadedAt = String(row.uploaded_at ?? "");
      if ((fromInstant && uploadedAt < fromInstant) || (toInstant && uploadedAt >= toInstant))
        continue;
      if (rows.length === MAX_EXPORT_ROWS) throw new SyncLogExportTooLarge();
      rows.push(MOBILE_SYNC_LOG_COLUMNS.map((key) => row[key]));
    }
    return rows;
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

  const columns = "log_id," + MOBILE_SYNC_LOG_COLUMNS.join(",");
  function query(after: number) {
    let read = supabase
      .from("mobile_sync_logs")
      .select(columns, { count: "exact" })
      .gt("log_id", after)
      .lte("log_id", latest!.log_id);
    if (fromInstant) read = read.gte("uploaded_at", fromInstant);
    if (toInstant) read = read.lt("uploaded_at", toInstant);
    return read.order("log_id").limit(500).returns<(ExportRow & { log_id: number })[]>();
  }

  const rows: unknown[][] = [];
  let after = 0;
  let remaining: number | null = null;
  do {
    const { data, error, count } = await query(after);
    if (error || count === null || (remaining !== null && count !== remaining)) {
      throw new Error("Sync log export could not verify the row count.");
    }
    if (count + rows.length > MAX_EXPORT_ROWS) throw new SyncLogExportTooLarge();
    if (data.length !== Math.min(count, 500))
      throw new Error("Sync log export returned a short page.");
    for (const row of data) rows.push(MOBILE_SYNC_LOG_COLUMNS.map((key) => row[key]));
    remaining = count - data.length;
    if (data.length) after = data[data.length - 1]!.log_id;
  } while (remaining > 0);
  return rows;
}
