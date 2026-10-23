import { describe, expect, it } from "vitest";
import {
  median,
  PERFORMANCE_CSV_HEADERS,
  PerformanceAttempt,
  performanceAttemptSchema,
  performanceCsvRow,
  performanceOutcomeFor,
  formatServerTiming,
  networkMs,
  parsePerformanceFilters,
  parseServerTiming,
  percentile,
  serverSplitFrom,
  summariseOverview,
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
    expect(record.record).toMatchObject({ start: null, end: null, ms: null });
  });

  it("leaves a request that was never sent empty, rather than inventing one", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt("T-01", "android", "lookup_typed", ID, clock);
    advance(2);
    const record = attempt.finish("malformed")!;
    expect(record.lookup).toMatchObject({ start: null, end: null, ms: null });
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
  testId: string | null,
  status: PerformanceAttemptRecord["status"],
  lookup: number | null,
  response: number,
  extra: Partial<PerformanceAttemptRecord> = {},
): PerformanceAttemptRecord {
  const at = extra.occurredAt ?? "2026-10-22T06:00:00.000Z";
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
    appVersion: "android 0.1.0",
    interrupted: false,
    ...extra,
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
    expect(cached.finish("success")!.record).toMatchObject({ start: null, end: null, ms: null });
  });
});

describe("percentile", () => {
  it("interpolates between ranks, as PERCENTILE.INC and percentile_cont do", () => {
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    expect(percentile(values, 50)).toBe(55);
    expect(percentile(values, 95)).toBe(95.5);
    expect(percentile([42], 95)).toBe(42);
    expect(percentile([], 50)).toBeNull();
  });
});

describe("summariseOverview", () => {
  const live = (lookup: number, response: number, extra = {}) =>
    attempt(null, "success", lookup, response, extra);

  it("keeps saved copies, failures and interrupted scans out of the live timings", () => {
    const overview = summariseOverview([
      live(100, 300),
      live(200, 500),
      live(9_000, 60_000, { interrupted: true }),
      attempt(null, "success_saved_copy", null, 40),
      attempt(null, "failed_offline", 8_000, 8_000),
      attempt(null, "no_pet", 90, 120),
    ]);
    expect(overview.attempts).toBe(6);
    expect(overview.interrupted).toBe(1);
    expect(overview.live.response).toEqual({ count: 2, p50: 400, p95: 490 });
    // Lookups wherever the server answered: two live, one no-pet; not the offline one.
    expect(overview.live.lookup.total.count).toBe(3);
    expect(overview.savedCopy).toMatchObject({ count: 1, p50: 40 });
    expect(overview.feedback.count).toBe(2);
    expect(overview.outcomes).toMatchObject({ success: 3, failed_offline: 1, no_pet: 1 });
  });

  it("leaves a missing span out rather than counting it as zero", () => {
    const overview = summariseOverview([live(100, 300)]);
    expect(overview.live.record.total).toEqual({ count: 0, p50: null, p95: null });
    expect(overview.live.record.network).toEqual({ count: 0, p50: null, p95: null });
  });

  it("groups by the pilot city's day", () => {
    const overview = summariseOverview([
      live(100, 300, { occurredAt: "2026-10-21T15:30:00.000Z" }), // 23:30 on the 21st
      live(100, 300, { occurredAt: "2026-10-21T16:30:00.000Z" }), // 00:30 on the 22nd
      attempt(null, "failed_error", null, 30_000, { occurredAt: "2026-10-21T17:00:00.000Z" }),
    ]);
    expect(overview.days.map((d) => [d.date, d.attempts, d.technicalFailures])).toEqual([
      ["2026-10-21", 1, 0],
      ["2026-10-22", 2, 1],
    ]);
  });
});

describe("parsePerformanceFilters", () => {
  it("falls back to the last seven days and ignores what it does not know", () => {
    expect(parsePerformanceFilters(new URLSearchParams("days=90&platform=ios&label=a:b"))).toEqual({
      days: 7,
      platform: null,
      operation: null,
      label: null,
    });
    expect(
      parsePerformanceFilters(
        new URLSearchParams("days=30&platform=android&operation=scan_nfc&label=T-01"),
      ),
    ).toEqual({ days: 30, platform: "android", operation: "scan_nfc", label: "T-01" });
  });
});

describe("the server's split of a request", () => {
  it("reads app and db from a Server-Timing header, in any order, with descriptions", () => {
    expect(parseServerTiming('db;desc="Supabase";dur=40.5, app;dur=95.25')).toEqual({
      serverMs: 95.25,
      dbMs: 40.5,
    });
    expect(parseServerTiming(formatServerTiming({ serverMs: 12, dbMs: 3 }))).toEqual({
      serverMs: 12,
      dbMs: 3,
    });
  });

  it("refuses a header missing either part, or with nonsense, rather than guessing", () => {
    expect(parseServerTiming("app;dur=10")).toBeNull();
    expect(parseServerTiming("app;dur=abc, db;dur=1")).toBeNull();
    expect(parseServerTiming(null)).toBeNull();
    expect(
      serverSplitFrom([
        { name: "app", duration: -1 },
        { name: "db", duration: 1 },
      ]),
    ).toBeNull();
  });

  it("never lets the database exceed the server's own time", () => {
    expect(
      serverSplitFrom([
        { name: "app", duration: 10 },
        { name: "db", duration: 15 },
      ]),
    ).toEqual({
      serverMs: 10,
      dbMs: 10,
    });
  });

  it("works out the network as the total less the server", () => {
    expect(networkMs({ start: "x", end: "y", ms: 320, serverMs: 110, dbMs: 70 })).toBe(210);
    expect(networkMs({ start: "x", end: "y", ms: 320 })).toBeNull();
  });

  it("is attached to the request it describes, and ignored if it claims more than was timed", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt(null, "android", "scan_nfc", ID, clock);
    attempt.startLookup();
    advance(300);
    attempt.endLookup();
    attempt.setServerSplit("lookup", { serverMs: 90, dbMs: 60 });
    attempt.startRecord();
    advance(100);
    attempt.endRecord();
    attempt.setServerSplit("record", { serverMs: 500, dbMs: 1 }); // more than the request took
    const record = attempt.finish("success")!;
    expect(record.lookup).toMatchObject({ ms: 300, serverMs: 90, dbMs: 60 });
    expect(networkMs(record.lookup)).toBe(210);
    expect(record.record).toMatchObject({ ms: 100, serverMs: null, dbMs: null });
  });
});

describe("the other measured operations", () => {
  it("times a save's or sync's request and its batch size", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt(null, "android", "sync_batch", ID, clock);
    attempt.startWrite();
    advance(250);
    attempt.endWrite();
    attempt.setServerSplit("write", { serverMs: 80, dbMs: 50 });
    attempt.setBatchSize(4);
    const record = attempt.finish("success")!;
    expect(record.write).toMatchObject({ ms: 250, serverMs: 80, dbMs: 50 });
    expect(record.batchSize).toBe(4);
    expect(performanceAttemptSchema.safeParse(record).success).toBe(true);
  });

  it("keeps the NFC wait apart from the response", () => {
    const { clock, advance } = fakeClock();
    const attempt = new PerformanceAttempt(null, "android", "scan_nfc", ID, clock);
    attempt.setNfcWait(4_200.456);
    advance(150);
    const record = attempt.finish("success")!;
    expect(record.nfcWaitMs).toBe(4_200.46);
    expect(record.response.ms).toBe(150);
  });

  it("leaves a sync out of the on-screen response figures", () => {
    const overview = summariseOverview([
      attempt(null, "success", null, 200, { operation: "save_record" }),
      attempt(null, "success", null, 9_000, { operation: "sync_batch" }),
    ]);
    expect(overview.live.response).toMatchObject({ count: 1, p50: 200 });
  });
});
