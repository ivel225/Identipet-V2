import { describe, expect, it } from "vitest";
import {
  median,
  PERFORMANCE_CSV_HEADERS,
  PerformanceAttempt,
  performanceAttemptSchema,
  performanceCsvRow,
  performanceOutcomeFor,
  summarisePerformance,
  type PerformanceAttemptRecord,
} from "@identipet/domain";

/**
 * The timing rules behind performance testing. The console and the phone
 * share them, so what a span means is fixed here, not in either app.
 */

const ID = "11111111-2222-4333-8444-555555555555";

/** A clock the test moves by hand: monotonic and wall advance together. */
function fakeClock(wallStart = Date.parse("2026-10-22T06:00:00.000Z")) {
  let mono = 1000;
  return {
    clock: { monotonic: () => mono, wall: () => wallStart + (mono - 1000) },
    advance: (ms: number) => {
      mono += ms;
    },
  };
}

describe("PerformanceAttempt", () => {
  it("times the lookup, the record and the response as separate spans", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "android", "scan_nfc", ID, clock);

    advance(5); // token, before anything is sent
    attempt.startLookup();
    advance(120.456);
    attempt.endLookup();
    advance(3);
    attempt.startRecord();
    advance(200);
    attempt.endRecord();
    advance(16.7); // drawing it

    const record = attempt.finish("success")!;
    expect(record.lookup.ms).toBe(120.46);
    expect(record.record.ms).toBe(200);
    expect(record.response.ms).toBe(345.16);
    // The response contains the retrievals; it is not their sum.
    expect(record.response.ms!).toBeGreaterThan(record.lookup.ms! + record.record.ms!);
  });

  it("dates every instant from the start, consistent with the durations", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "web", "lookup_typed", ID, clock);
    advance(10);
    attempt.startLookup();
    advance(90);
    attempt.endLookup();
    const record = attempt.finish("no_pet", "unknown")!;

    expect(record.occurredAt).toBe("2026-10-22T06:00:00.000Z");
    expect(record.response.start).toBe("2026-10-22T06:00:00.000Z");
    expect(record.lookup.start).toBe("2026-10-22T06:00:00.010Z");
    expect(record.lookup.end).toBe("2026-10-22T06:00:00.100Z");
    expect(record.record).toEqual({ start: null, end: null, ms: null });
  });

  it("leaves a request that was never sent empty, rather than inventing one", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "android", "lookup_typed", ID, clock);
    advance(2);
    const record = attempt.finish("malformed")!;
    expect(record.lookup).toEqual({ start: null, end: null, ms: null });
    expect(record.response.ms).toBe(2);
  });

  it("closes a request still open when the attempt ends", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "android", "scan_nfc", ID, clock);
    attempt.startLookup();
    advance(8000);
    const record = attempt.finish("failed_offline")!;
    expect(record.lookup.ms).toBe(8000);
  });

  it("is recorded once", () => {
    const { clock } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "web", "scan_nfc", ID, clock);
    expect(attempt.finish("success")).not.toBeNull();
    expect(attempt.finish("abandoned")).toBeNull();
  });

  it("produces exactly what the upload schema accepts", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("Bulua morning", "android", "scan_nfc", ID, clock);
    attempt.startLookup();
    advance(50);
    attempt.endLookup();
    expect(performanceAttemptSchema.safeParse(attempt.finish("success")).success).toBe(true);
  });
});

describe("the upload schema", () => {
  const { clock } = fakeClock();
  const valid = new PerformanceAttempt("T-01", "web", "scan_nfc", ID, clock).finish("success")!;

  it.each([
    ["a test ID with a tag code's characters", { testId: "identipet:v1:abc" }],
    ["free text in the error code", { errorCode: "Maria Santos not found" }],
    ["an unknown status", { status: "ok" }],
    ["a negative duration", { response: { ...valid.response, ms: -1 } }],
    ["a duration with no start", { lookup: { start: null, end: null, ms: 12 } }],
  ])("refuses %s", (_name, change) => {
    expect(performanceAttemptSchema.safeParse({ ...valid, ...change }).success).toBe(false);
  });
});

describe("performanceOutcomeFor", () => {
  it.each([
    ["known", "success", null],
    ["unknown", "no_pet", "unknown"],
    ["unassigned", "no_pet", "unassigned"],
    ["malformed", "malformed", null],
    ["rate_limited", "refused", "rate_limited"],
  ] as const)("%s → %s", (result, status, errorCode) => {
    expect(performanceOutcomeFor(result)).toEqual({ status, errorCode });
  });
});

function attempt(
  testId: string,
  status: PerformanceAttemptRecord["status"],
  lookup: number | null,
  response: number,
): PerformanceAttemptRecord {
  const at = "2026-10-22T06:00:00.000Z";
  return {
    attemptId: crypto.randomUUID(),
    testId,
    platform: "android",
    operation: "scan_nfc",
    status,
    errorCode: null,
    occurredAt: at,
    response: { start: at, end: at, ms: response },
    lookup: { start: lookup === null ? null : at, end: lookup === null ? null : at, ms: lookup },
    record: { start: null, end: null, ms: null },
  };
}

describe("summarisePerformance", () => {
  it("counts failures and takes medians, response over displayed attempts only", () => {
    const [summary] = summarisePerformance([
      attempt("T-01", "success", 100, 300),
      attempt("T-01", "success", 140, 500),
      attempt("T-01", "failed_offline", 8000, 8000),
    ]);
    expect(summary).toMatchObject({
      testId: "T-01",
      attempts: 3,
      succeeded: 2,
      failed: 1,
      medianLookupMs: 140,
      medianResponseMs: 400,
    });
  });

  it("takes the middle of an odd list and the mean of the middle two of an even one", () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNull();
  });
});

describe("performanceCsvRow", () => {
  it("fills every column, blank where a request was never sent", () => {
    const row = performanceCsvRow(attempt("T-01", "malformed", null, 2), (iso) => iso);
    expect(row).toHaveLength(PERFORMANCE_CSV_HEADERS.length);
    expect(row[PERFORMANCE_CSV_HEADERS.indexOf("lookup_retrieval_ms")]).toBe("");
    expect(row[PERFORMANCE_CSV_HEADERS.indexOf("response_ms")]).toBe(2);
  });
});

describe("a record span measured by the browser", () => {
  it("is taken as given, on the same clock, and left empty when there was no request", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "web", "scan_nfc", ID, clock);
    attempt.startRecord();
    advance(400); // includes React rendering — not what the span should be
    attempt.setRecordSpan(1010, 1180.5);
    expect(attempt.finish("success")!.record.ms).toBe(170.5);

    const cached = new PerformanceAttempt("T-01", "web", "scan_nfc", ID, clock);
    cached.startRecord();
    cached.setRecordSpan(null, null);
    expect(cached.finish("success")!.record).toEqual({ start: null, end: null, ms: null });
  });
});
