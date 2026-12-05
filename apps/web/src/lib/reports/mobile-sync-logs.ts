import "server-only";
import type { SyncLogEntry } from "@identipet/domain";
import { can } from "@identipet/domain";
import { DATA_SOURCE } from "@/lib/data/source";
import { store } from "@/lib/data/store";
import { createClient } from "@/lib/supabase/server";
import { resolvePage, toPage } from "@/lib/data/page-request";
import type { Page } from "@/lib/data/repository.types";
import type { SessionViewer } from "@/lib/session/viewer";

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

/**
 * The CSV and the console show the sync-log fields plus the uploader's display
 * name. Never the staff ID, the device, or anything from the records synced.
 */
export const MOBILE_SYNC_LOG_EXPORT_COLUMNS = [...MOBILE_SYNC_LOG_COLUMNS, "staff_name"] as const;

export const MOBILE_SYNC_LOG_STATUSES = [
  "open",
  "complete",
  "nothing_to_sync",
  "incomplete",
  "pending",
  "syncing",
  "synced",
  "failed",
] as const;
export type MobileSyncLogStatus = (typeof MOBILE_SYNC_LOG_STATUSES)[number];

type LogColumn = (typeof MOBILE_SYNC_LOG_COLUMNS)[number];
type LogFields = Partial<Record<LogColumn, string | number | null>>;
export type MobileSyncLogRow = LogFields & { staff_name: string | null };

/**
 * Who may read uploaded sync logs: audit readers, never Field Personnel.
 *
 * Field Personnel are excluded by role as well as by capability, so a stray
 * `view_audit_log` grant to a field account still does not open the page.
 * Migration 067 applies the same rule in the database.
 */
export function canReadMobileSyncLogs(viewer: SessionViewer | null | undefined): boolean {
  if (!viewer?.active) return false;
  return viewer.role !== "field_personnel" && can(viewer, "view_audit_log");
}

export interface MobileSyncLogFilters {
  /** Case-insensitive part of the uploader's display name. */
  staff?: string;
  status?: MobileSyncLogStatus;
  /** Inclusive UTC upload date, YYYY-MM-DD. */
  from?: string;
  /** Exclusive UTC upload date, YYYY-MM-DD. */
  to?: string;
}

const MAX_STAFF_FILTER = 120;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RANGE_MESSAGE = "Choose a valid UTC date range. The end date is excluded.";

function validDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const parsed = new Date(value + "T00:00:00.000Z");
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/**
 * One parser for the page and the CSV, so a filter means the same rows in both.
 *
 * A filter that cannot be honoured is refused rather than ignored: an export
 * that quietly drops "device" or one of two staff names looks complete and is
 * not. The field app sends no device identifier, so a device filter is refused.
 */
export function parseMobileSyncLogFilters(
  params: URLSearchParams,
): { ok: true; filters: MobileSyncLogFilters } | { ok: false; message: string } {
  if (params.has("device")) {
    return { ok: false, message: "The field app does not send a device identifier." };
  }
  for (const key of ["staff", "status", "from", "to"]) {
    if (params.getAll(key).length > 1) {
      return { ok: false, message: `Choose one ${key} filter.` };
    }
  }

  const filters: MobileSyncLogFilters = {};
  const staff = params.get("staff")?.trim();
  if (staff) {
    if (staff.length > MAX_STAFF_FILTER) {
      return { ok: false, message: "That staff name is too long." };
    }
    filters.staff = staff;
  }

  const status = params.get("status")?.trim();
  if (status) {
    if (!(MOBILE_SYNC_LOG_STATUSES as readonly string[]).includes(status)) {
      return { ok: false, message: "Choose a listed status." };
    }
    filters.status = status as MobileSyncLogStatus;
  }

  for (const key of ["from", "to"] as const) {
    const value = params.get(key)?.trim();
    if (!value) continue;
    if (!validDate(value)) return { ok: false, message: RANGE_MESSAGE };
    filters[key] = value;
  }
  if (filters.from && filters.to && filters.from >= filters.to) {
    return { ok: false, message: RANGE_MESSAGE };
  }
  return { ok: true, filters };
}

/** The filters as URL parameters, for pager links and the CSV link. */
export function mobileSyncLogFilterParams(
  filters: MobileSyncLogFilters,
): Record<string, string | undefined> {
  return { staff: filters.staff, status: filters.status, from: filters.from, to: filters.to };
}

// ---------------------------------------------------------------------------
// Fixtures

/*
  On globalThis, like the main fixture store: a production build gives the
  upload route and the console page separate module instances, so a
  module-level map would show the page none of the uploads.
*/
type FixtureLogs = Map<string, { profileId: string; row: LogFields }>;
const FIXTURE_KEY = Symbol.for("identipet.fixtures.mobileSyncLogs");
const fixtures: FixtureLogs = ((globalThis as typeof globalThis & { [FIXTURE_KEY]?: FixtureLogs })[
  FIXTURE_KEY
] ??= new Map());

export async function recordMobileSyncLogs(entries: SyncLogEntry[], profileId: string) {
  if (DATA_SOURCE === "fixtures") {
    const now = new Date().toISOString();
    for (const entry of entries) {
      const id = `${profileId}:${entry.log_kind}:${entry.entry_id}`;
      const uploadedAt = fixtures.get(id)?.row.uploaded_at ?? now;
      fixtures.set(id, { profileId, row: { ...entry, uploaded_at: uploadedAt } });
    }
    return entries.length;
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("record_mobile_sync_logs", { p_entries: entries });
  if (error || data !== entries.length) throw new Error("Sync log upload failed.");
  return data as number;
}

function fixtureMatches(filters: MobileSyncLogFilters): MobileSyncLogRow[] {
  const names = new Map(store().profiles.map((profile) => [profile.id, profile.displayName]));
  const fromInstant = filters.from ? filters.from + "T00:00:00.000Z" : undefined;
  const toInstant = filters.to ? filters.to + "T00:00:00.000Z" : undefined;
  const staff = filters.staff?.toLowerCase();
  const rows: MobileSyncLogRow[] = [];
  for (const { profileId, row } of fixtures.values()) {
    const uploadedAt = String(row.uploaded_at ?? "");
    if (fromInstant && uploadedAt < fromInstant) continue;
    if (toInstant && uploadedAt >= toInstant) continue;
    if (filters.status && row.status !== filters.status) continue;
    const name = names.get(profileId) ?? null;
    if (staff && !(name ?? "").toLowerCase().includes(staff)) continue;
    rows.push({ ...row, staff_name: name });
  }
  // Newest upload first; among equal times, the most recently stored first.
  return rows.reverse().sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at)));
}

// ---------------------------------------------------------------------------
// Reads

export const MAX_EXPORT_ROWS = 10_000;

export class SyncLogExportTooLarge extends Error {
  constructor() {
    super(
      "More than 10,000 sync log entries match. Use from and to UTC dates to export a shorter period.",
    );
  }
}

/** Migration 067 is not applied, so staff names cannot be read yet. */
export class SyncLogStaffUnavailable extends Error {
  constructor() {
    super(
      "Filtering by staff needs a database update that is not applied yet. Clear the staff filter.",
    );
  }
}

const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);

interface ReadResult {
  total: number;
  rows: MobileSyncLogRow[];
  /** False until migration 067 is applied: rows then carry no staff name. */
  staffNames: boolean;
}

type ReadMode = { kind: "page"; page?: number; pageSize?: number } | { kind: "export" };
type Client = Awaited<ReturnType<typeof createClient>>;

async function readFromDatabase(
  filters: MobileSyncLogFilters,
  mode: ReadMode,
): Promise<ReadResult> {
  const supabase = await createClient();
  const resolved = mode.kind === "page" ? resolvePage(mode, Number.MAX_SAFE_INTEGER) : null;
  const { data, error } = await supabase.rpc("read_mobile_sync_logs", {
    p_staff: filters.staff ?? null,
    p_from: filters.from ?? null,
    p_to: filters.to ?? null,
    p_status: filters.status ?? null,
    p_page: resolved?.page ?? 1,
    p_page_size: resolved?.pageSize ?? MAX_EXPORT_ROWS,
    p_export: mode.kind === "export",
  });
  if (!error && data) {
    const result = data as { total: number; rows: MobileSyncLogRow[] };
    if (mode.kind === "export" && result.total > MAX_EXPORT_ROWS) {
      throw new SyncLogExportTooLarge();
    }
    return { total: result.total, rows: result.rows, staffNames: true };
  }
  if (!error || !MISSING_FUNCTION.has(error.code)) throw new Error("Sync logs are unavailable.");

  // Migration 067 is not applied: read the table directly under its existing
  // policy. The uploader is not a readable column, so no name and no staff filter.
  if (filters.staff) throw new SyncLogStaffUnavailable();
  return mode.kind === "export"
    ? exportDirect(supabase, filters)
    : pageDirect(supabase, filters, mode.page, mode.pageSize);
}

function directQuery(
  supabase: Client,
  filters: MobileSyncLogFilters,
  columns: string,
  head = false,
) {
  let read = supabase.from("mobile_sync_logs").select(columns, { count: "exact", head });
  if (filters.from) read = read.gte("uploaded_at", filters.from + "T00:00:00.000Z");
  if (filters.to) read = read.lt("uploaded_at", filters.to + "T00:00:00.000Z");
  if (filters.status) read = read.eq("status", filters.status);
  return read;
}

async function pageDirect(
  supabase: Client,
  filters: MobileSyncLogFilters,
  page?: number,
  pageSize?: number,
): Promise<ReadResult> {
  const counted = await directQuery(supabase, filters, "log_id", true);
  if (counted.error || counted.count === null) throw new Error("Sync logs are unavailable.");
  if (counted.count === 0) return { total: 0, rows: [], staffNames: false };
  const resolved = resolvePage({ page, pageSize }, counted.count);
  const { data, error } = await directQuery(supabase, filters, MOBILE_SYNC_LOG_COLUMNS.join(","))
    .order("uploaded_at", { ascending: false })
    .order("log_id", { ascending: false })
    .range(resolved.from, resolved.to)
    .returns<LogFields[]>();
  if (error || !data) throw new Error("Sync logs are unavailable.");
  return {
    total: counted.count,
    rows: data.map((row) => ({ ...row, staff_name: null })),
    staffNames: false,
  };
}

async function exportDirect(supabase: Client, filters: MobileSyncLogFilters): Promise<ReadResult> {
  const { data: latest, error: latestError } = await supabase
    .from("mobile_sync_logs")
    .select("log_id")
    .order("log_id", { ascending: false })
    .limit(1)
    .maybeSingle<{ log_id: number }>();
  if (latestError) throw new Error("Sync log export failed.");
  if (!latest) return { total: 0, rows: [], staffNames: false };

  const columns = "log_id," + MOBILE_SYNC_LOG_COLUMNS.join(",");
  const rows: MobileSyncLogRow[] = [];
  let after = 0;
  let remaining: number | null = null;
  do {
    const { data, error, count } = await directQuery(supabase, filters, columns)
      .gt("log_id", after)
      .lte("log_id", latest.log_id)
      .order("log_id")
      .limit(500)
      .returns<(LogFields & { log_id: number })[]>();
    if (error || !data || count === null || (remaining !== null && count !== remaining)) {
      throw new Error("Sync log export could not verify the row count.");
    }
    if (count + rows.length > MAX_EXPORT_ROWS) throw new SyncLogExportTooLarge();
    if (data.length !== Math.min(count, 500)) {
      throw new Error("Sync log export returned a short page.");
    }
    for (const { log_id: _logId, ...row } of data) rows.push({ ...row, staff_name: null });
    remaining = count - data.length;
    if (data.length) after = data[data.length - 1]!.log_id;
  } while (remaining > 0);
  // Read oldest first so the walk is stable; export newest first, like the page.
  rows.reverse();
  return { total: rows.length, rows, staffNames: false };
}

/** One page of uploaded sync logs, newest upload first. */
export async function listMobileSyncLogsPage(
  filters: MobileSyncLogFilters,
  request: { page?: number; pageSize?: number } = {},
): Promise<{ page: Page<MobileSyncLogRow>; staffNames: boolean }> {
  if (DATA_SOURCE === "fixtures") {
    const matches = fixtureMatches(filters);
    const resolved = resolvePage(request, matches.length);
    return {
      page: toPage(
        matches.slice(resolved.from, resolved.from + resolved.pageSize),
        matches.length,
        resolved,
      ),
      staffNames: true,
    };
  }
  const result = await readFromDatabase(filters, { kind: "page", ...request });
  // The database clamps the page against its own count; resolve it again here
  // so the pager shows the page the rows came from.
  const resolved = resolvePage(request, result.total);
  return { page: toPage(result.rows, result.total, resolved), staffNames: result.staffNames };
}

/** Every matching row for the CSV, or a refusal when there are too many. */
export async function exportMobileSyncLogs(filters: MobileSyncLogFilters): Promise<unknown[][]> {
  const rows =
    DATA_SOURCE === "fixtures"
      ? fixtureMatches(filters)
      : (await readFromDatabase(filters, { kind: "export" })).rows;
  if (rows.length > MAX_EXPORT_ROWS) throw new SyncLogExportTooLarge();
  return rows.map((row) => MOBILE_SYNC_LOG_EXPORT_COLUMNS.map((key) => row[key] ?? null));
}
