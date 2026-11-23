import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher, uuid } from "./helpers/offline";
import type { QueueItem } from "../src/outbox";

/**
 * Reconnect runs and the headline delay:
 *
 *     reconnect_sync_delay_ms = last_required_cloud_ack_received_at - network_restored_at
 *
 * Driven with a controlled UTC clock (fake Date) and a controlled monotonic
 * clock, so each case states exactly what the phone observed and when.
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
vi.mock("expo-crypto", () => ({ randomUUID: () => uuid(++n) }));

const ANA = { profileId: "ana", deployment: "https://identipet.example" };

type Runs = typeof import("../src/sync-runs");
type Clock = typeof import("../src/clock");
let runs: Runs;
let clock: Clock;
let mono = 0;

async function load(processId = "p1") {
  vi.resetModules();
  (await import("../src/vault")).setCipher(cipher);
  clock = await import("../src/clock");
  clock.setClockForTests({ mono: () => mono, processId });
  runs = await import("../src/sync-runs");
}

let cipher = testCipher();

function at(iso: string, monoMs?: number) {
  vi.setSystemTime(new Date(iso));
  if (monoMs !== undefined) mono = monoMs;
}

function item(
  id: number,
  entity: "owner_draft" | "pet_draft" | "scan_event" | "household_location",
  extra: Partial<QueueItem> = {},
): QueueItem {
  return {
    version: 2,
    operation: { clientOperationId: uuid(id), entity, capturedAt: 0, payload: {} } as never,
    state: "pending",
    attempts: 0,
    attemptLog: [],
    nextAttemptAt: 0,
    localSavedAt: "2026-11-23T11:00:00.000Z",
    queuedAt: "2026-11-23T11:00:00.000Z",
    ...extra,
  };
}

function ack(i: QueueItem, iso: string, monoMs: number, processId = "p1"): QueueItem {
  return {
    ...i,
    state: "synced",
    attempts: Math.max(1, i.attempts),
    attemptLog: [{ requestId: "r", startedAt: iso, finishedAt: iso, result: "applied" }],
    entityId: "s",
    receipt: {
      entityId: "s",
      persistedAt: iso,
      status: "applied",
      profileId: "ana",
      evidence: "response",
    },
    cloudAckReceivedAt: iso,
    cloudAckMono: { processId, at: monoMs },
    reconciledAt: iso,
  };
}

beforeEach(async () => {
  storage.clear();
  n = 100;
  mono = 0;
  cipher = testCipher();
  vi.useFakeTimers({ toFake: ["Date"] });
  await load();
});

afterEach(() => {
  vi.useRealTimers();
});

const backlog = () => [item(1, "owner_draft"), item(2, "pet_draft"), item(3, "scan_event")];

describe("the headline delay", () => {
  it("is 18 seconds from 12:00:00 to the last receipt at 12:00:18, incomplete before then", async () => {
    let queue = backlog();
    at("2026-11-23T11:59:00.000Z", 1_000);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 61_000);
    const opened = await runs.observe(ANA, "reachable", queue);
    expect(opened?.members).toEqual([uuid(1), uuid(2), uuid(3)]);
    expect(opened?.networkRestoredAt).toBe("2026-11-23T12:00:00.000Z");

    // Two of three receipts: still open.
    at("2026-11-23T12:00:07.000Z", 68_000);
    queue = [
      ack(queue[0]!, "2026-11-23T12:00:07.000Z", 68_000),
      ack(queue[1]!, "2026-11-23T12:00:07.000Z", 68_000),
      queue[2]!,
    ];
    let [run] = await runs.update(ANA, queue, true);
    expect(run?.status).toBe("open");
    expect(runs.summarise(run!, queue)).toMatchObject({ backlog: 3, confirmed: 2, unresolved: 1 });

    at("2026-11-23T12:00:18.000Z", 79_000);
    queue = [queue[0]!, queue[1]!, ack(queue[2]!, "2026-11-23T12:00:18.000Z", 79_000)];
    [run] = await runs.update(ANA, queue, true);
    expect(run?.status).toBe("complete");
    expect(run?.delayMs).toBe(18_000);
    expect(run?.quality).toBe("measured");
    const summary = runs.summarise(run!, queue);
    expect(summary.delaySeconds).toBe(18);
    expect(runs.describeDelay(summary)).toBe("18 seconds");
    expect(summary.lastAckAt).toBe("2026-11-23T12:00:18.000Z");
  });

  it("keeps the final receipt time apart from local reconciliation", async () => {
    let queue = [item(1, "owner_draft")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    const acked = ack(queue[0]!, "2026-11-23T12:00:05.000Z", 65_000);
    queue = [{ ...acked, reconciledAt: "2026-11-23T12:00:05.400Z" }];
    const [run] = await runs.update(ANA, queue);
    expect(run?.lastAckAt).toBe("2026-11-23T12:00:05.000Z");
    expect(run?.syncFinishedAt).toBe("2026-11-23T12:00:05.400Z");
    expect(run?.delayMs).toBe(5_000);
  });
});

describe("what counts as a restoration", () => {
  it("a Wi-Fi with no internet is not one, and nor is a candidate connection", async () => {
    const queue = backlog();
    await runs.observe(ANA, "offline", queue);
    expect(await runs.observe(ANA, "candidate", queue)).toBeNull();
    expect(await runs.listRuns(ANA)).toHaveLength(0);
    // Captive portal: classified offline (connected, no internet).
    expect(runs.classify({ isConnected: true, isInternetReachable: false })).toBe("offline");
    expect(runs.classify({ isConnected: true })).toBe("candidate");
    expect(runs.classify({ isConnected: true, isInternetReachable: true })).toBe("reachable");
  });

  it("offline → candidate → reachable restores at the confirmed moment", async () => {
    const queue = backlog();
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T11:59:30.000Z", 30_000);
    await runs.observe(ANA, "candidate", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    const opened = await runs.observe(ANA, "reachable", queue);
    expect(opened?.networkRestoredAt).toBe("2026-11-23T12:00:00.000Z");
  });

  it("internet before the backend is ready: the wait stays inside the delay", async () => {
    let queue = [item(1, "owner_draft")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    at("2026-11-23T12:00:10.000Z", 70_000);
    let [run] = await runs.update(ANA, queue, false); // server not answering
    expect(run?.backendReadyAt).toBeNull();
    at("2026-11-23T12:00:40.000Z", 100_000);
    [run] = await runs.update(ANA, queue, true);
    expect(run?.backendReadyAt).toBe("2026-11-23T12:00:40.000Z");
    queue = [ack(queue[0]!, "2026-11-23T12:00:41.000Z", 101_000)];
    [run] = await runs.update(ANA, queue, true);
    expect(run?.delayMs).toBe(41_000);
  });
});

describe("flaps, late work and failures", () => {
  it("a connection lost mid-run keeps the original start and records the interruption", async () => {
    let queue = backlog();
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    at("2026-11-23T12:00:05.000Z", 65_000);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:09.000Z", 69_000);
    expect(await runs.observe(ANA, "reachable", queue)).toBeNull(); // no second run
    queue = queue.map((i) => ack(i, "2026-11-23T12:00:20.000Z", 80_000));
    const [run] = await runs.update(ANA, queue);
    expect(await runs.listRuns(ANA)).toHaveLength(1);
    expect(run?.interruptions).toEqual([
      { lostAt: "2026-11-23T12:00:05.000Z", restoredAt: "2026-11-23T12:00:09.000Z" },
    ]);
    expect(run?.delayMs).toBe(20_000);
  });

  it("work created after the snapshot is counted separately and cannot move the finish", async () => {
    let queue = [item(1, "owner_draft")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    at("2026-11-23T12:00:03.000Z", 63_000);
    const late = item(9, "pet_draft", { queuedAt: "2026-11-23T12:00:03.000Z" });
    queue = [ack(queue[0]!, "2026-11-23T12:00:04.000Z", 64_000), late];
    const [run] = await runs.update(ANA, queue);
    expect(run?.status).toBe("complete");
    expect(run?.delayMs).toBe(4_000);
    expect(runs.summarise(run!, queue).lateAdded).toBe(1);
  });

  it("an empty backlog is Nothing to sync", async () => {
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", []);
    at("2026-11-23T12:00:00.000Z", 60_000);
    const opened = await runs.observe(ANA, "reachable", []);
    expect(opened?.status).toBe("nothing_to_sync");
    expect(runs.describeDelay(runs.summarise(opened!, []))).toBe("Nothing to sync");
  });

  it("a permanent failure closes the run incomplete, never as a success", async () => {
    let queue = [item(1, "owner_draft"), item(2, "scan_event")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    queue = [
      ack(queue[0]!, "2026-11-23T12:00:02.000Z", 62_000),
      { ...queue[1]!, state: "failed", needsAttention: true, reason: "invalid_payload" },
    ];
    const [run] = await runs.update(ANA, queue);
    expect(run?.status).toBe("incomplete");
    expect(run?.delayMs).toBeNull();
    expect(run?.reasons).toContain("1 need attention");
  });

  it("discarded work keeps the run incomplete and says so", async () => {
    let queue = [item(1, "owner_draft"), item(2, "pet_draft")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    queue = [ack(queue[0]!, "2026-11-23T12:00:02.000Z", 62_000)]; // the pet was discarded
    const [run] = await runs.update(ANA, queue);
    expect(run?.status).toBe("incomplete");
    expect(run?.reasons[0]).toMatch(/discarded/);
  });

  it("household locations are outside the headline backlog", async () => {
    const queue = [item(1, "owner_draft"), item(2, "household_location")];
    await runs.observe(ANA, "offline", queue);
    const opened = await runs.observe(ANA, "reachable", queue);
    expect(opened?.members).toEqual([uuid(1)]);
  });
});

describe("a cold start (found on a real phone)", () => {
  it("opens a run even when the first readings are a placeholder and a candidate", async () => {
    const queue = [item(1, "owner_draft")];
    expect(await runs.observe(ANA, "unknown", queue)).toBeNull();
    expect(await runs.observe(ANA, "candidate", queue)).toBeNull();
    const opened = await runs.observe(ANA, "reachable", queue);
    expect(opened?.members).toEqual([uuid(1)]);
    expect(opened?.restoration).toBe("unknown");
    expect(opened?.qualityReason).toBe("restoration_not_observed");
  });

  it("still does not open a second run for reachable → candidate → reachable", async () => {
    const queue = [item(1, "owner_draft")];
    await runs.observe(ANA, "reachable", queue);
    await runs.observe(ANA, "candidate", queue);
    expect(await runs.observe(ANA, "reachable", queue)).toBeNull();
    expect(await runs.listRuns(ANA)).toHaveLength(1);
  });
});

describe("samples that cannot be measured exactly", () => {
  it("a cold start already online has no restoration time", async () => {
    const queue = [item(1, "owner_draft")];
    const opened = await runs.observe(ANA, "reachable", queue);
    expect(opened?.networkRestoredAt).toBeNull();
    const [run] = await runs.update(ANA, [ack(queue[0]!, "2026-11-23T12:00:05.000Z", 5_000)]);
    expect(run?.delayMs).toBeNull();
    expect(run?.quality).toBe("unavailable");
    expect(run?.qualityReason).toBe("restoration_not_observed");
  });

  it("a restoration while the app was closed is estimated, not observed", async () => {
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", [item(1, "owner_draft")]);
    await load("p2"); // the app restarted
    at("2026-11-23T12:00:00.000Z", 10);
    const queue = [item(1, "owner_draft")];
    const opened = await runs.observe(ANA, "reachable", queue);
    expect(opened?.restoration).toBe("not_observed");
    const [run] = await runs.update(ANA, [ack(queue[0]!, "2026-11-23T12:00:06.000Z", 6_010, "p2")]);
    expect(run?.quality).toBe("estimated");
    expect(run?.qualityReason).toBe("restored_while_not_observed");
    expect(run?.delayMs).toBe(6_000);
  });

  it("a restart during the run falls back to UTC and says so", async () => {
    const queue = [item(1, "owner_draft")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    await load("p2");
    at("2026-11-23T12:00:30.000Z", 500);
    const [run] = await runs.update(ANA, [ack(queue[0]!, "2026-11-23T12:00:30.000Z", 500, "p2")]);
    expect(run?.quality).toBe("estimated");
    expect(run?.qualityReason).toBe("app_restarted");
    expect(run?.delayMs).toBe(30_000);
  });

  it("a clock change is detected: monotonic time is used and the sample is estimated", async () => {
    const queue = [item(1, "owner_draft")];
    at("2026-11-23T11:59:00.000Z", 0);
    await runs.observe(ANA, "offline", queue);
    at("2026-11-23T12:00:00.000Z", 60_000);
    await runs.observe(ANA, "reachable", queue);
    // 10 s really passed, but the wall clock was moved forward an hour.
    const [run] = await runs.update(ANA, [ack(queue[0]!, "2026-11-23T13:00:10.000Z", 70_000)]);
    expect(run?.delayMs).toBe(10_000);
    expect(run?.quality).toBe("estimated");
    expect(run?.qualityReason).toBe("clock_changed");
  });

  it("is never clamped to zero when the clocks disagree", () => {
    const result = runs.measure({
      networkRestoredAt: "2026-11-23T12:00:10.000Z",
      restoredMono: { processId: "a", at: 0 },
      lastAckAt: "2026-11-23T12:00:00.000Z",
      lastAckMono: { processId: "b", at: 0 },
      restoration: "observed",
    });
    expect(result).toEqual({
      delayMs: null,
      quality: "unavailable",
      qualityReason: "clock_inconsistent",
    });
  });
});

describe("the export", () => {
  it("carries run ids and counts, never operation ids", async () => {
    const queue = backlog();
    await runs.observe(ANA, "offline", queue);
    const opened = await runs.observe(ANA, "reachable", queue);
    const text = JSON.stringify(runs.summarise(opened!, queue));
    expect(text).not.toContain(uuid(1));
    expect(text).toContain(opened!.runId);
  });
});
