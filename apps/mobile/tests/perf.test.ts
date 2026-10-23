import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Scan performance on the phone: every scan measured, with no switch; an
 * optional label; a finished attempt queued (capped), sent with the outbox —
 * kept when there is no signal, never sent twice, dropped if the server
 * refuses its shape; a scan the app was backgrounded during marked
 * interrupted.
 */

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
let n = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () => `11111111-2222-4333-8444-${String(++n).padStart(12, "0")}`,
}));
vi.mock("expo-constants", () => ({ default: { expoConfig: { version: "0.1.0" } } }));
let appStateListener: ((state: string) => void) | null = null;
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, listener: (state: string) => void) => {
      appStateListener = listener;
      return { remove() {} };
    },
  },
}));
vi.mock("../src/api", () => ({
  identityHeaders: () => ({ Authorization: "Bearer test" }),
}));

const perf = await import("../src/perf");

const IDENTITY = { baseUrl: "http://localhost:3000", role: "veterinary_staff" as const };
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
// The phone has animation frames; the test runner does not.
vi.stubGlobal("requestAnimationFrame", (callback: () => void) => setTimeout(callback, 0));

/** Let the serialised queue write land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  storage.clear();
  n = 0;
  fetchMock.mockReset();
  await perf.savePerfSettings({ label: "" });
});

describe("collection", () => {
  it("measures every scan, with no switch", () => {
    const attempt = perf.beginAttempt("scan_nfc");
    expect(attempt).not.toBeNull();
    expect(attempt!.testId).toBeNull();
    expect(attempt!.appVersion).toBe("android 0.1.0");
  });

  it("tags scans with a label when one is set, and survives a restart", async () => {
    await perf.savePerfSettings({ label: "T-01" });
    expect(perf.beginAttempt("scan_nfc")!.testId).toBe("T-01");
    expect(await perf.loadPerfSettings()).toEqual({ label: "T-01" });
  });

  it("refuses an unusable label rather than half-saving it", async () => {
    await perf.savePerfSettings({ label: "T-01" });
    await perf.savePerfSettings({ label: "bad:label" });
    expect(perf.perfSettings().label).toBe("T-01");
  });

  it("marks a scan interrupted when the app goes to the background", () => {
    const attempt = perf.beginAttempt("scan_nfc")!;
    appStateListener?.("background");
    expect(attempt.finish("success")!.interrupted).toBe(true);
  });
});

describe("the queue", () => {
  async function finishOne(status: "success" | "failed_offline" = "success") {
    const attempt = perf.beginAttempt("scan_nfc")!;
    perf.complete(attempt, status);
    await settle();
    return attempt;
  }

  it("keeps failures, and records an attempt once", async () => {
    const attempt = await finishOne("failed_offline");
    perf.complete(attempt, "success");
    await settle();
    expect(await perf.queuedPerformanceCount()).toBe(1);
  });

  it("sends the queue and empties it", async () => {
    await finishOne();
    await finishOne();
    fetchMock.mockResolvedValue({ status: 200 });
    await perf.drainPerformance(IDENTITY);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("http://localhost:3000/api/performance");
    const body = JSON.parse(init.body);
    expect(body.attempts).toHaveLength(2);
    expect(body.attempts[0]).toMatchObject({ testId: null, platform: "android" });
    expect(await perf.queuedPerformanceCount()).toBe(0);
  });

  it("keeps the queue with no signal, and on a server error", async () => {
    await finishOne();
    fetchMock.mockRejectedValueOnce(new Error("offline"));
    await perf.drainPerformance(IDENTITY);
    fetchMock.mockResolvedValueOnce({ status: 503 });
    await perf.drainPerformance(IDENTITY);
    expect(await perf.queuedPerformanceCount()).toBe(1);
  });

  it("drops a batch the server refuses for its shape, rather than resending it forever", async () => {
    await finishOne();
    fetchMock.mockResolvedValue({ status: 400 });
    await perf.drainPerformance(IDENTITY);
    expect(await perf.queuedPerformanceCount()).toBe(0);
  });

  it("keeps only the newest results when the phone is offline for a long time", async () => {
    storage.set(
      "identipet.perf.queue.v1",
      JSON.stringify(Array.from({ length: 500 }, (_, i) => ({ attemptId: `old-${i}` }))),
    );
    await finishOne();
    expect(await perf.queuedPerformanceCount()).toBe(500);
  });
});

describe("handing a scan to the pet's record", () => {
  it("is taken once, by that pet only", () => {
    const attempt = perf.beginAttempt("scan_nfc")!;
    perf.handOver("pet-1", attempt);
    expect(perf.peekHandedOver("pet-2")).toBeNull();
    expect(perf.takeOver("pet-1")).toBe(attempt);
    expect(perf.takeOver("pet-1")).toBeNull();
  });

  it("is recorded as not displayed if the record never shows", () => {
    vi.useFakeTimers();
    try {
      const attempt = perf.beginAttempt("scan_nfc")!;
      perf.handOver("pet-1", attempt);
      vi.advanceTimersByTime(30_000);
      expect(attempt.isFinished).toBe(true);
      expect(perf.takeOver("pet-1")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("timing a save", () => {
  it("records the save and its outcome", async () => {
    await perf.timeSave(async (timing) => {
      timing?.start();
      timing?.end({ serverMs: 20, dbMs: 10 });
      return { kind: "conflict", message: "changed" };
    }, perf.saveOutcome);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const [queued] = JSON.parse(storage.get("identipet.perf.queue.v1") ?? "[]");
    expect(queued).toMatchObject({
      operation: "save_record",
      status: "refused",
      errorCode: "conflict",
      write: { serverMs: null },
    });
  });

  it("still records a save that threw, as a failure", async () => {
    await expect(
      perf.timeSave(async () => {
        throw new Error("storage");
      }, perf.saveOutcome),
    ).rejects.toThrow("storage");
    await settle();
    const [queued] = JSON.parse(storage.get("identipet.perf.queue.v1") ?? "[]");
    expect(queued).toMatchObject({ status: "failed_error", errorCode: "save_error" });
  });

  it.each([
    ["saved", "success", null],
    ["recorded", "success", null],
    ["offline", "failed_offline", null],
    ["invalid", "refused", "invalid"],
    ["refused", "refused", "refused"],
  ])("maps %s to %s", (kind, status, errorCode) => {
    expect(perf.saveOutcome({ kind })).toEqual({ status, errorCode });
  });
});
