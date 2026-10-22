import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Performance testing on the phone: off by default, a finished attempt queued,
 * the queue sent with the outbox — kept when there is no signal, never sent
 * twice, and dropped if the server refuses its shape.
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
vi.mock("../src/api", () => ({
  identityHeaders: () => ({ Authorization: "Bearer test" }),
}));

const perf = await import("../src/perf");

const IDENTITY = { baseUrl: "http://localhost:3000", role: "veterinary_staff" as const };
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

/** Let the serialised queue write land. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(async () => {
  storage.clear();
  n = 0;
  fetchMock.mockReset();
  await perf.savePerfSettings({ enabled: false, testId: "" });
});

describe("the switch", () => {
  it("measures nothing while off", () => {
    expect(perf.beginAttempt("scan_nfc")).toBeNull();
  });

  it("will not turn on without a usable test ID", async () => {
    await perf.savePerfSettings({ enabled: true, testId: "bad:id" });
    expect(perf.perfSettings().enabled).toBe(false);
  });

  it("survives a restart", async () => {
    await perf.savePerfSettings({ enabled: true, testId: "T-01" });
    expect(await perf.loadPerfSettings()).toEqual({ enabled: true, testId: "T-01" });
  });
});

describe("the queue", () => {
  async function finishOne(status: "success" | "failed_offline" = "success") {
    const attempt = perf.beginAttempt("scan_nfc");
    expect(attempt).not.toBeNull();
    perf.complete(attempt, status);
    await settle();
    return attempt!;
  }

  beforeEach(async () => {
    await perf.savePerfSettings({ enabled: true, testId: "T-01" });
  });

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
    expect(body.attempts[0]).toMatchObject({ testId: "T-01", platform: "android" });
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
});

describe("handing a scan to the pet's record", () => {
  it("is taken once, by that pet only", async () => {
    await perf.savePerfSettings({ enabled: true, testId: "T-01" });
    const attempt = perf.beginAttempt("scan_nfc")!;
    perf.handOver("pet-1", attempt);
    expect(perf.peekHandedOver("pet-2")).toBeNull();
    expect(perf.takeOver("pet-1")).toBe(attempt);
    expect(perf.takeOver("pet-1")).toBeNull();
  });
});

describe("a scan whose record never shows", () => {
  it("is recorded as not displayed, not left to be finished by a later visit", async () => {
    vi.useFakeTimers();
    try {
      await perf.savePerfSettings({ enabled: true, testId: "T-01" });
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
