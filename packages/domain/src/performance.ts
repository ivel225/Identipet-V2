import { z } from "zod";
import type { ScanResult } from "./types";

/**
 * Performance testing: how long a scan takes, measured during real use.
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
 * no record ids, no locations. A test ID, what was done, when, how long, and
 * how it ended.
 */

export const PERFORMANCE_OPERATIONS = ["scan_nfc", "lookup_typed"] as const;
export type PerformanceOperation = (typeof PERFORMANCE_OPERATIONS)[number];

export const PERFORMANCE_OPERATION_LABELS: Record<PerformanceOperation, string> = {
  scan_nfc: "NFC collar scan",
  lookup_typed: "Typed tag lookup",
};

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

/** A test ID: what the tester names a run, e.g. "T-01" or "Bulua morning". */
export const PERFORMANCE_TEST_ID = /^[A-Za-z0-9][A-Za-z0-9 _.\-]{0,39}$/;

/** One request's span. Null start means the request was never sent. */
export interface PerformanceSpan {
  start: string | null;
  end: string | null;
  ms: number | null;
}

/** One finished attempt, as stored and exported. */
export interface PerformanceAttemptRecord {
  attemptId: string;
  testId: string;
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
}

const iso = z.string().datetime({ offset: true });
const ms = z.number().finite().min(0).max(600_000);
// A duration needs both ends; a span never opened has neither.
const span = z
  .object({ start: iso.nullable(), end: iso.nullable(), ms: ms.nullable() })
  .refine((s) => (s.ms === null) === (s.start === null || s.end === null), {
    message: "A duration needs a start and an end.",
  });

export const performanceAttemptSchema = z.object({
  attemptId: z.string().uuid(),
  testId: z.string().regex(PERFORMANCE_TEST_ID),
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
  private finished = false;

  constructor(
    readonly testId: string,
    readonly platform: PerformancePlatform,
    readonly operation: PerformanceOperation,
    attemptId: string,
    private readonly clock: PerformanceClock,
  ) {
    this.attemptId = attemptId;
    this.monoStart = clock.monotonic();
    this.wallStart = clock.wall();
  }

  get isFinished(): boolean {
    return this.finished;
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

  private span(start: number | null, end: number | null): PerformanceSpan {
    return {
      start: this.instant(start),
      end: this.instant(end),
      ms: start !== null && end !== null ? roundMs(end - start) : null,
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

    return {
      attemptId: this.attemptId,
      testId: this.testId,
      platform: this.platform,
      operation: this.operation,
      status,
      errorCode,
      occurredAt: new Date(this.wallStart).toISOString(),
      response: this.span(this.monoStart, end),
      lookup: this.span(this.lookupStart, this.lookupEnd),
      record: this.span(this.recordStart, this.recordEnd),
    };
  }
}

/** The CSV the website exports: one row per attempt, in this column order. */
export const PERFORMANCE_CSV_HEADERS = [
  "test_id",
  "attempt_id",
  "platform",
  "operation",
  "date_time",
  "status",
  "error_code",
  "lookup_retrieval_start",
  "lookup_retrieval_end",
  "lookup_retrieval_ms",
  "record_retrieval_start",
  "record_retrieval_end",
  "record_retrieval_ms",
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
  return [
    attempt.testId,
    attempt.attemptId,
    attempt.platform,
    PERFORMANCE_OPERATION_LABELS[attempt.operation],
    formatInstant(attempt.occurredAt),
    attempt.status,
    attempt.errorCode ?? "",
    at(attempt.lookup.start),
    at(attempt.lookup.end),
    num(attempt.lookup.ms),
    at(attempt.record.start),
    at(attempt.record.end),
    num(attempt.record.ms),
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

/** Per test ID: how many attempts, how many succeeded, and the median of each measure. */
export function summarisePerformance(
  attempts: readonly PerformanceAttemptRecord[],
): PerformanceTestSummary[] {
  const byTest = new Map<string, PerformanceAttemptRecord[]>();
  for (const attempt of attempts) {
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
