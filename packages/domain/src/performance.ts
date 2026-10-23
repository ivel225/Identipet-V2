import { z } from "zod";
import type { ScanResult, UserRole } from "./types";
import { pilotDateOf } from "./pilot-time";

/**
 * Scan performance: how long a scan takes, measured automatically on every
 * real scan (migration 047 — no switch, no test run needed).
 *
 * Two different things are measured, and they are never added together —
 * the first is part of the second:
 *
 *   * DATA RETRIEVAL TIME — one request to the cloud, from the moment it is
 *     sent until its data has been fully received (the body read, not just the
 *     headers). A scan makes up to two: the tag LOOKUP (`/api/scan/resolve`,
 *     or the console's server action), then the pet RECORD. Each is its own
 *     span, so neither hides inside the other.
 *   * DATA RESPONSE TIME — from the user's action (the collar tag read, or a
 *     typed code submitted) until the pet's information is on screen.
 *
 * Every number here comes from the device's own clock during an actual
 * operation; nothing is typed in or simulated. Durations come from a
 * MONOTONIC high-resolution clock (`performance.now()`), so a clock
 * correction mid-scan cannot produce a negative or inflated figure. The
 * date-and-time columns are the wall clock at the attempt's start, carried
 * forward by the monotonic clock — so they agree with the durations exactly.
 *
 * A failed attempt is recorded with its status, never dropped: a test run that
 * omitted its failures would report a system faster and more reliable than
 * the one in the field.
 *
 * Nothing about a person or an animal is recorded — no names, no tag codes,
 * no record ids, no locations, and not which member of staff scanned: only
 * the role of whoever's device sent it, set by the server. An optional label
 * groups a formal test run; ordinary scans carry none.
 */

export const PERFORMANCE_OPERATIONS = [
  "scan_nfc",
  "lookup_typed",
  /** Opening a pet's record from the Pets list. */
  "open_pet",
  /** Saving a record (website forms; phone edits sent straight to the server). */
  "save_record",
  /** The phone sending its queued captures and edits. */
  "sync_batch",
] as const;
export type PerformanceOperation = (typeof PERFORMANCE_OPERATIONS)[number];

export const PERFORMANCE_OPERATION_LABELS: Record<PerformanceOperation, string> = {
  scan_nfc: "NFC collar scan",
  lookup_typed: "Typed tag lookup",
  open_pet: "Open pet from list",
  save_record: "Save a record",
  sync_batch: "Phone sync",
};

/** Operations that end with something on screen; a sync has no screen to time. */
export const DISPLAYED_OPERATIONS: readonly PerformanceOperation[] = [
  "scan_nfc",
  "lookup_typed",
  "open_pet",
  "save_record",
];

export const PERFORMANCE_STATUSES = [
  /** The pet's information was displayed. */
  "success",
  /** Displayed, but from the phone's saved copy because the request failed. */
  "success_saved_copy",
  /** The lookup answered, with no pet to show: unknown, unassigned, inactive tag. */
  "no_pet",
  /** The input was not a tag code; nothing was sent. */
  "malformed",
  /** The server refused: signed out, not permitted, rate limited. */
  "refused",
  /** The request could not reach the server. */
  "failed_offline",
  /** The server answered with an error. */
  "failed_error",
  /** The person left before the information was displayed. */
  "abandoned",
] as const;
export type PerformanceStatus = (typeof PERFORMANCE_STATUSES)[number];

export const PERFORMANCE_PLATFORMS = ["web", "android"] as const;
export type PerformancePlatform = (typeof PERFORMANCE_PLATFORMS)[number];

/** An optional label for a formal test run, e.g. "T-01" or "Bulua morning". */
export const PERFORMANCE_TEST_ID = /^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,39}$/;

/** Which build measured an attempt, e.g. "0.1.0" or "web 0.1.0". */
export const PERFORMANCE_APP_VERSION = /^[A-Za-z0-9 ._+\-]{1,40}$/;

/** How long raw attempts are kept (migration 047). */
export const PERFORMANCE_RETENTION_DAYS = 30;

/** One request's span. Null start means the request was never sent. */
export interface PerformanceSpan {
  start: string | null;
  end: string | null;
  ms: number | null;
  /**
   * The server's own account of the request (`Server-Timing`): how long its
   * handler ran, and how much of that was waiting on the database (the query
   * and the server's hop to it). Null where the server did not report it.
   * The network is the rest: `ms - serverMs`.
   */
  serverMs?: number | null;
  dbMs?: number | null;
}

/** What a server reports about one request. */
export interface ServerSplit {
  serverMs: number;
  dbMs: number;
}

/** `app;dur=12.5, db;dur=4.25` — the standard `Server-Timing` header. */
export function formatServerTiming(split: ServerSplit): string {
  return `app;dur=${split.serverMs}, db;dur=${split.dbMs}`;
}

/** Read `app` and `db` from a `Server-Timing` header, or null if either is missing. */
export function parseServerTiming(header: string | null | undefined): ServerSplit | null {
  if (!header) return null;
  return serverSplitFrom(
    header.split(",").map((part) => {
      const [name = "", ...params] = part.trim().split(";");
      const dur = params.map((p) => p.trim()).find((p) => p.startsWith("dur="));
      return { name: name.trim(), duration: dur ? Number(dur.slice(4)) : NaN };
    }),
  );
}

/** The same, from a browser's `PerformanceResourceTiming.serverTiming` entries. */
export function serverSplitFrom(
  entries: readonly { name: string; duration: number }[],
): ServerSplit | null {
  const app = entries.find((e) => e.name === "app")?.duration;
  const db = entries.find((e) => e.name === "db")?.duration;
  if (app === undefined || db === undefined || !Number.isFinite(app) || !Number.isFinite(db)) {
    return null;
  }
  if (app < 0 || db < 0 || app > 600_000) return null;
  return { serverMs: app, dbMs: Math.min(db, app) };
}

/** The network share of a span — what is left once the server's own time is taken out. */
export function networkMs(span: PerformanceSpan | undefined): number | null {
  if (!span || span.ms === null || span.serverMs === null || span.serverMs === undefined) {
    return null;
  }
  return Math.max(0, roundMs(span.ms - span.serverMs));
}

/** One finished attempt, as stored and exported. */
export interface PerformanceAttemptRecord {
  attemptId: string;
  /** The optional label of a formal test run; null for ordinary scans. */
  testId: string | null;
  platform: PerformancePlatform;
  operation: PerformanceOperation;
  status: PerformanceStatus;
  /** A short code, never a server message: "http_500", "timeout", "rate_limited". */
  errorCode: string | null;
  /** When the attempt began (the user's action), ISO 8601. */
  occurredAt: string;
  response: PerformanceSpan;
  lookup: PerformanceSpan;
  record: PerformanceSpan;
  /** A save's or a sync's request. */
  write?: PerformanceSpan;
  /**
   * From pressing Scan until the collar was read. Includes the person bringing
   * the phone to the tag, so it is reported apart and never inside the
   * response. Null when the reader was listening without a press.
   */
  nfcWaitMs?: number | null;
  /** How many queued operations a sync sent. */
  batchSize?: number | null;
  /** Which build measured it. */
  appVersion: string | null;
  /**
   * The app went to the background during the attempt. Kept and counted, but
   * left out of the speed figures: its duration measures the person, not the
   * system.
   */
  interrupted: boolean;
  /** Set by the server from the sender's profile; never sent by a client. */
  recorderRole?: UserRole | null;
}

const iso = z.string().datetime({ offset: true });
const ms = z.number().finite().min(0).max(600_000);
// A duration needs both ends; a span never opened has neither.
const span = z
  .object({
    start: iso.nullable(),
    end: iso.nullable(),
    ms: ms.nullable(),
    serverMs: ms.nullable().optional(),
    dbMs: ms.nullable().optional(),
  })
  .refine((s) => (s.ms === null) === (s.start === null || s.end === null), {
    message: "A duration needs a start and an end.",
  });

export const performanceAttemptSchema = z.object({
  attemptId: z.string().uuid(),
  testId: z.string().regex(PERFORMANCE_TEST_ID).nullable(),
  platform: z.enum(PERFORMANCE_PLATFORMS),
  operation: z.enum(PERFORMANCE_OPERATIONS),
  status: z.enum(PERFORMANCE_STATUSES),
  errorCode: z
    .string()
    .regex(/^[a-z0-9_]{1,40}$/)
    .nullable(),
  occurredAt: iso,
  response: span,
  lookup: span,
  record: span,
  write: span.optional(),
  nfcWaitMs: ms.nullable().optional(),
  batchSize: z.number().int().min(0).max(1000).nullable().optional(),
  appVersion: z.string().regex(PERFORMANCE_APP_VERSION).nullable(),
  interrupted: z.boolean(),
});

export const performanceUploadSchema = z.object({
  attempts: z.array(performanceAttemptSchema).min(1).max(50),
});

export type PerformanceUpload = z.infer<typeof performanceUploadSchema>;

/** Durations to a hundredth of a millisecond: finer than any clock here resolves. */
function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

export interface PerformanceClock {
  /** Monotonic, milliseconds — `performance.now()`. */
  monotonic: () => number;
  /** Wall clock, epoch milliseconds — `Date.now()`. */
  wall: () => number;
}

/**
 * Times one attempt. Created at the user's action; its spans are opened and
 * closed around each request; `finish` closes the response and returns the
 * record. Calls after `finish`, and a second `finish`, are ignored — an
 * attempt is recorded once.
 */
export class PerformanceAttempt {
  readonly attemptId: string;
  private readonly wallStart: number;
  private readonly monoStart: number;
  private lookupStart: number | null = null;
  private lookupEnd: number | null = null;
  private recordStart: number | null = null;
  private recordEnd: number | null = null;
  private writeStart: number | null = null;
  private writeEnd: number | null = null;
  private readonly splits: Partial<Record<"lookup" | "record" | "write", ServerSplit>> = {};
  private nfcWait: number | null = null;
  private batch: number | null = null;
  private finished = false;
  private interrupted = false;

  constructor(
    readonly testId: string | null,
    readonly platform: PerformancePlatform,
    readonly operation: PerformanceOperation,
    attemptId: string,
    private readonly clock: PerformanceClock,
    readonly appVersion: string | null = null,
  ) {
    this.attemptId = attemptId;
    this.monoStart = clock.monotonic();
    this.wallStart = clock.wall();
  }

  get isFinished(): boolean {
    return this.finished;
  }

  /** The app went to the background before the attempt finished. */
  markInterrupted(): void {
    if (!this.finished) this.interrupted = true;
  }

  startLookup(): void {
    if (!this.finished && this.lookupStart === null) this.lookupStart = this.clock.monotonic();
  }
  endLookup(): void {
    if (!this.finished && this.lookupStart !== null && this.lookupEnd === null) {
      this.lookupEnd = this.clock.monotonic();
    }
  }
  startRecord(): void {
    if (!this.finished && this.recordStart === null) this.recordStart = this.clock.monotonic();
  }
  endRecord(): void {
    if (!this.finished && this.recordStart !== null && this.recordEnd === null) {
      this.recordEnd = this.clock.monotonic();
    }
  }

  startWrite(): void {
    if (!this.finished && this.writeStart === null) this.writeStart = this.clock.monotonic();
  }
  endWrite(): void {
    if (!this.finished && this.writeStart !== null && this.writeEnd === null) {
      this.writeEnd = this.clock.monotonic();
    }
  }

  /** What the server said about one of the requests (`Server-Timing`). */
  setServerSplit(request: "lookup" | "record" | "write", split: ServerSplit | null): void {
    if (!this.finished && split) this.splits[request] = split;
  }

  /** From pressing Scan to the tag being read, measured on the same clock. */
  setNfcWait(ms: number | null): void {
    if (!this.finished && ms !== null && ms >= 0) this.nfcWait = roundMs(ms);
  }

  /** How many queued operations a sync sent. */
  setBatchSize(size: number): void {
    if (!this.finished) this.batch = size;
  }

  /** When the record request was started, on the monotonic clock; null if not yet. */
  get recordStartedAt(): number | null {
    return this.recordStart;
  }

  /**
   * Set the record span from a measurement taken elsewhere on the SAME
   * monotonic clock — the browser's own resource timing for the request, which
   * ends when the body was fully received. Null for both means no request was
   * made (the page came from cache), and the span is left empty rather than
   * estimated.
   */
  setRecordSpan(start: number | null, end: number | null): void {
    if (this.finished) return;
    this.recordStart = start;
    this.recordEnd = start === null ? null : end;
  }

  /** A monotonic reading as a wall-clock instant, consistent with the durations. */
  private instant(mono: number | null): string | null {
    return mono === null ? null : new Date(this.wallStart + (mono - this.monoStart)).toISOString();
  }

  private span(start: number | null, end: number | null, split?: ServerSplit): PerformanceSpan {
    const ms = start !== null && end !== null ? roundMs(end - start) : null;
    // A server can only account for a request that was actually timed.
    const reported = ms !== null && split && split.serverMs <= ms ? split : undefined;
    return {
      start: this.instant(start),
      end: this.instant(end),
      ms,
      serverMs: reported ? roundMs(reported.serverMs) : null,
      dbMs: reported ? roundMs(reported.dbMs) : null,
    };
  }

  /**
   * Close the attempt. The response span ends now for a success, and for a
   * failure ends when the failure was shown — either way, now.
   */
  finish(
    status: PerformanceStatus,
    errorCode: string | null = null,
    /**
     * When the response ended, if not now — a display measured earlier, while
     * a request that streamed on past it was still being timed.
     */
    endedAt?: number,
  ): PerformanceAttemptRecord | null {
    if (this.finished) return null;
    this.finished = true;
    const end = endedAt ?? this.clock.monotonic();
    // A request still open when the attempt ends ended with it.
    if (this.lookupStart !== null && this.lookupEnd === null) this.lookupEnd = end;
    if (this.recordStart !== null && this.recordEnd === null) this.recordEnd = end;
    if (this.writeStart !== null && this.writeEnd === null) this.writeEnd = end;

    return {
      attemptId: this.attemptId,
      testId: this.testId,
      platform: this.platform,
      operation: this.operation,
      status,
      errorCode,
      occurredAt: new Date(this.wallStart).toISOString(),
      response: this.span(this.monoStart, end),
      lookup: this.span(this.lookupStart, this.lookupEnd, this.splits.lookup),
      record: this.span(this.recordStart, this.recordEnd, this.splits.record),
      write: this.span(this.writeStart, this.writeEnd, this.splits.write),
      nfcWaitMs: this.nfcWait,
      batchSize: this.batch,
      appVersion: this.appVersion,
      interrupted: this.interrupted,
    };
  }
}

/** The CSV the website exports: one row per attempt, in this column order. */
export const PERFORMANCE_CSV_HEADERS = [
  "date_time",
  "attempt_id",
  "platform",
  "app_version",
  "role",
  "operation",
  "status",
  "error_code",
  "interrupted",
  "test_label",
  "batch_size",
  "nfc_wait_ms",
  "lookup_retrieval_start",
  "lookup_retrieval_end",
  "lookup_retrieval_ms",
  "lookup_server_ms",
  "lookup_database_ms",
  "lookup_network_ms",
  "record_retrieval_start",
  "record_retrieval_end",
  "record_retrieval_ms",
  "record_server_ms",
  "record_database_ms",
  "record_network_ms",
  "write_request_start",
  "write_request_end",
  "write_request_ms",
  "write_server_ms",
  "write_database_ms",
  "write_network_ms",
  "response_start",
  "response_end",
  "response_ms",
] as const;

export function performanceCsvRow(
  attempt: PerformanceAttemptRecord,
  formatInstant: (iso: string) => string,
): (string | number)[] {
  const at = (value: string | null) => (value ? formatInstant(value) : "");
  const num = (value: number | null) => (value === null ? "" : value);
  // Start, end, total, then the server's share, the database's, and the network's.
  const spanCells = (span: PerformanceSpan | undefined) => [
    at(span?.start ?? null),
    at(span?.end ?? null),
    num(span?.ms ?? null),
    num(span?.serverMs ?? null),
    num(span?.dbMs ?? null),
    num(networkMs(span)),
  ];
  return [
    formatInstant(attempt.occurredAt),
    attempt.attemptId,
    attempt.platform,
    attempt.appVersion ?? "",
    attempt.recorderRole ?? "",
    PERFORMANCE_OPERATION_LABELS[attempt.operation],
    attempt.status,
    attempt.errorCode ?? "",
    attempt.interrupted ? "yes" : "no",
    attempt.testId ?? "",
    num(attempt.batchSize ?? null),
    num(attempt.nfcWaitMs ?? null),
    ...spanCells(attempt.lookup),
    ...spanCells(attempt.record),
    ...spanCells(attempt.write),
    at(attempt.response.start),
    at(attempt.response.end),
    num(attempt.response.ms),
  ];
}

/** The median of the numbers given, or null for none. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : roundMs((sorted[mid - 1]! + sorted[mid]!) / 2);
}

export interface PerformanceTestSummary {
  testId: string;
  attempts: number;
  succeeded: number;
  failed: number;
  medianLookupMs: number | null;
  medianRecordMs: number | null;
  medianResponseMs: number | null;
}

/** Per test label (labelled runs only): attempts, successes, and the median of each measure. */
export function summarisePerformance(
  attempts: readonly PerformanceAttemptRecord[],
): PerformanceTestSummary[] {
  const byTest = new Map<string, PerformanceAttemptRecord[]>();
  for (const attempt of attempts) {
    if (attempt.testId === null) continue;
    byTest.set(attempt.testId, [...(byTest.get(attempt.testId) ?? []), attempt]);
  }
  const ok = (a: PerformanceAttemptRecord) =>
    a.status === "success" || a.status === "success_saved_copy";
  const values = (
    list: PerformanceAttemptRecord[],
    pick: (a: PerformanceAttemptRecord) => number | null,
  ) => list.map(pick).filter((v): v is number => v !== null);

  return [...byTest.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([testId, list]) => {
      const succeeded = list.filter(ok);
      return {
        testId,
        attempts: list.length,
        succeeded: succeeded.length,
        failed: list.length - succeeded.length,
        medianLookupMs: median(values(list, (a) => a.lookup.ms)),
        medianRecordMs: median(values(list, (a) => a.record.ms)),
        // Response time is only meaningful where something was displayed.
        medianResponseMs: median(values(succeeded, (a) => a.response.ms)),
      };
    });
}

/**
 * How a lookup's answer ends an attempt, said once for both apps: a known
 * tag is a success once its pet is on screen; every other answer ends on the
 * result card with what it was.
 */
export function performanceOutcomeFor(result: ScanResult): {
  status: PerformanceStatus;
  errorCode: string | null;
} {
  switch (result) {
    case "known":
      return { status: "success", errorCode: null };
    case "malformed":
      return { status: "malformed", errorCode: null };
    case "unauthorized":
    case "rate_limited":
      return { status: "refused", errorCode: result };
    default:
      return { status: "no_pet", errorCode: result };
  }
}

/**
 * The p-th percentile (0–100), interpolated between ranks — the same rule as
 * PostgreSQL's `percentile_cont` and a spreadsheet's PERCENTILE.INC, so the
 * figure on screen can be checked against the CSV. Null for no values.
 */
export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = (Math.min(Math.max(p, 0), 100) / 100) * (sorted.length - 1);
  const low = Math.floor(rank);
  const high = Math.ceil(rank);
  return roundMs(sorted[low]! + (sorted[high]! - sorted[low]!) * (rank - low));
}

export interface TimingStats {
  /** How many attempts the figures are drawn from. */
  count: number;
  p50: number | null;
  p95: number | null;
}

function stats(values: readonly number[]): TimingStats {
  return { count: values.length, p50: percentile(values, 50), p95: percentile(values, 95) };
}

export interface PerformanceDay {
  /** The pilot city's date, "YYYY-MM-DD". */
  date: string;
  attempts: number;
  displayed: number;
  /** Failures of the system itself: offline, server error, not displayed. */
  technicalFailures: number;
  response: TimingStats;
}

/** A request's total, and the parts the server accounted for. */
export interface SplitStats {
  total: TimingStats;
  server: TimingStats;
  database: TimingStats;
  network: TimingStats;
}

export interface PerformanceOverview {
  attempts: number;
  /** How many ended each way. */
  outcomes: Record<PerformanceStatus, number>;
  /** Attempts the app was backgrounded during: counted, not timed. */
  interrupted: number;
  /** Completed live, not interrupted. */
  live: { lookup: SplitStats; record: SplitStats; write: SplitStats; response: TimingStats };
  /** From pressing Scan to the tag being read: includes the person, so kept apart. */
  nfcWait: TimingStats;
  /** Displayed from the phone's saved copy, with no signal. */
  savedCopy: TimingStats;
  /** How long until a failure or a "no pet" answer was shown. */
  feedback: TimingStats;
  /** Oldest first. */
  days: PerformanceDay[];
}

/** Statuses that are the system failing, as opposed to a tag simply not being registered. */
export const TECHNICAL_FAILURES: readonly PerformanceStatus[] = [
  "failed_offline",
  "failed_error",
  "abandoned",
];

/**
 * The scan performance overview: outcomes, and p50 / p95 for each timing.
 *
 * Kept apart so no figure flatters or slanders the system: live displays are
 * timed separately from saved copies; failures and "no pet" answers have
 * their own feedback time; interrupted attempts are counted but not timed;
 * a lookup is timed wherever the server answered. Missing spans are left out,
 * never counted as zero.
 */
export function summariseOverview(
  attempts: readonly PerformanceAttemptRecord[],
): PerformanceOverview {
  const outcomes = Object.fromEntries(PERFORMANCE_STATUSES.map((s) => [s, 0])) as Record<
    PerformanceStatus,
    number
  >;
  for (const a of attempts) outcomes[a.status] += 1;

  const timed = attempts.filter((a) => !a.interrupted);
  const pick = (
    list: readonly PerformanceAttemptRecord[],
    f: (a: PerformanceAttemptRecord) => number | null,
  ) => list.map(f).filter((v): v is number => v !== null);

  const live = timed.filter((a) => a.status === "success");
  const displayedLive = live.filter((a) => DISPLAYED_OPERATIONS.includes(a.operation));
  const split = (
    list: readonly PerformanceAttemptRecord[],
    of: (a: PerformanceAttemptRecord) => PerformanceSpan | undefined,
  ): SplitStats => ({
    total: stats(pick(list, (a) => of(a)?.ms ?? null)),
    server: stats(pick(list, (a) => of(a)?.serverMs ?? null)),
    database: stats(pick(list, (a) => of(a)?.dbMs ?? null)),
    network: stats(pick(list, (a) => networkMs(of(a)))),
  });
  const answered = timed.filter(
    (a) =>
      a.status === "success" ||
      a.status === "success_saved_copy" ||
      a.status === "no_pet" ||
      a.status === "refused",
  );
  const feedback = timed.filter(
    (a) =>
      a.status !== "success" &&
      a.status !== "success_saved_copy" &&
      a.status !== "abandoned" &&
      DISPLAYED_OPERATIONS.includes(a.operation),
  );

  const byDay = new Map<string, PerformanceAttemptRecord[]>();
  for (const a of attempts) {
    const day = pilotDateOf(a.occurredAt);
    if (!day) continue;
    byDay.set(day, [...(byDay.get(day) ?? []), a]);
  }

  return {
    attempts: attempts.length,
    outcomes,
    interrupted: attempts.length - timed.length,
    live: {
      lookup: split(answered, (a) => a.lookup),
      record: split(live, (a) => a.record),
      write: split(live, (a) => a.write),
      response: stats(pick(displayedLive, (a) => a.response.ms)),
    },
    nfcWait: stats(pick(timed, (a) => a.nfcWaitMs ?? null)),
    savedCopy: stats(
      pick(
        timed.filter((a) => a.status === "success_saved_copy"),
        (a) => a.response.ms,
      ),
    ),
    feedback: stats(pick(feedback, (a) => a.response.ms)),
    days: [...byDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, list]) => ({
        date,
        attempts: list.length,
        displayed: list.filter(
          (a) =>
            (a.status === "success" || a.status === "success_saved_copy") &&
            DISPLAYED_OPERATIONS.includes(a.operation),
        ).length,
        technicalFailures: list.filter((a) => TECHNICAL_FAILURES.includes(a.status)).length,
        response: stats(
          pick(
            list.filter(
              (a) =>
                a.status === "success" &&
                !a.interrupted &&
                DISPLAYED_OPERATIONS.includes(a.operation),
            ),
            (a) => a.response.ms,
          ),
        ),
      })),
  };
}

/** What the overview's filters may narrow to. */
export interface PerformanceFilters {
  /** Last N days, 1–30. */
  days: number;
  platform: PerformancePlatform | null;
  operation: PerformanceOperation | null;
  /** A test label, or null for every attempt. */
  label: string | null;
}

export const PERFORMANCE_DAY_CHOICES = [1, 7, 14, 30] as const;

/** Parse the overview's filters from a query string; anything unknown falls back to the default. */
export function parsePerformanceFilters(params: URLSearchParams): PerformanceFilters {
  const days = Number(params.get("days"));
  const platform = params.get("platform");
  const operation = params.get("operation");
  const label = params.get("label")?.trim() ?? "";
  return {
    days: Number.isInteger(days) && days >= 1 && days <= PERFORMANCE_RETENTION_DAYS ? days : 7,
    platform: (PERFORMANCE_PLATFORMS as readonly string[]).includes(platform ?? "")
      ? (platform as PerformancePlatform)
      : null,
    operation: (PERFORMANCE_OPERATIONS as readonly string[]).includes(operation ?? "")
      ? (operation as PerformanceOperation)
      : null,
    label: PERFORMANCE_TEST_ID.test(label) ? label : null,
  };
}

/** The same filters, as a query string for links and the export. */
export function performanceFilterQuery(filters: PerformanceFilters): string {
  const query = new URLSearchParams({ days: String(filters.days) });
  if (filters.platform) query.set("platform", filters.platform);
  if (filters.operation) query.set("operation", filters.operation);
  if (filters.label) query.set("label", filters.label);
  return query.toString();
}

/** How each outcome reads on screen, in both apps. */
export const PERFORMANCE_STATUS_LABELS: Record<PerformanceStatus, string> = {
  success: "Completed",
  success_saved_copy: "Displayed from saved copy",
  no_pet: "No pet for this tag",
  malformed: "Not a tag code",
  refused: "Refused",
  failed_offline: "No connection",
  failed_error: "Server error or not displayed",
  abandoned: "Left before displayed",
};

export const PERFORMANCE_PLATFORM_LABELS: Record<PerformancePlatform, string> = {
  web: "Website",
  android: "Phone app",
};

/** The start of the overview's period: `days` before now, as an instant. */
export function performanceSince(days: number, now: number = Date.now()): string {
  return new Date(now - days * 86_400_000).toISOString();
}
