// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOutbox, type OutboxState } from "../src/useOutbox";

/**
 * Sync now skips retry waits (A53, 2026-12-04): with Wi-Fi up but the server
 * unreachable, failed items backed off up to a minute, and pressing Sync now
 * after the server came back still waited it out (64–77 s to All synced).
 *
 * The Queue's Sync now and a reconnect ask every queue to skip waits after a
 * lost connection or a server failure. The ordinary 15-second sync does not.
 * Records still go first: photographs and tag links need their server ids.
 */

const m = vi.hoisted(() => ({
  observation: "unknown" as string,
  applied: 0,
  calls: [] as { queue: string; retryNow: boolean | undefined }[],
}));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock("../src/outbox", () => {
  const empty = { items: [], syncing: 0, needsAttention: 0 };
  return {
    appliedEntityIds: async () => new Map(),
    drain: async (options: { retryNow?: boolean }) => {
      m.calls.push({ queue: "records", retryNow: options.retryNow });
      return {
        attempted: m.applied,
        applied: m.applied,
        duplicate: 0,
        failed: 0,
        rejected: 0,
        offline: false,
        requests: [],
      };
    },
    snapshot: async () => empty,
    summarise: () => empty,
    workScope: () => ({ profileId: "staff", deployment: "https://identipet.example" }),
  };
});
vi.mock("../src/photos", () => ({
  drainPhotos: async (options: { retryNow?: boolean }) => {
    m.calls.push({ queue: "photos", retryNow: options.retryNow });
    return { uploaded: 0 };
  },
  pendingPhotos: async () => [],
}));
vi.mock("../src/queue-owner", () => ({ queueOwner: () => undefined, sendableBy: () => true }));
vi.mock("../src/tag-links", () => ({
  drainTagLinks: async (options: { retryNow?: boolean }) => {
    m.calls.push({ queue: "tagLinks", retryNow: options.retryNow });
  },
  tagLinks: async () => [],
}));
vi.mock("../src/offline-tags", () => ({
  drainOfflineTags: async () => 0,
  offlineTags: async () => [],
}));
vi.mock("../src/stock-cache", () => ({ refreshStockQuietly: async () => undefined }));
vi.mock("../src/perf", () => ({
  beginAttempt: () => null,
  complete: () => undefined,
  drainPerformance: async () => undefined,
}));
vi.mock("../src/connectivity", () => ({
  useNetwork: () => ({ online: true, observation: m.observation }),
}));
vi.mock("../src/queue-events", () => ({ onQueued: () => () => undefined }));
vi.mock("../src/sync-log-upload", () => ({ sendSyncLogs: async () => undefined }));
vi.mock("../src/offline-register", () => ({
  refreshOfflineRegister: async () => ({ kind: "skipped" }),
  registerStatus: async () => null,
}));
vi.mock("../src/sync-runs", () => ({
  listRuns: async () => [],
  observe: async () => undefined,
  summarise: () => ({}),
  update: async () => undefined,
}));

let root: Root;
let box: HTMLDivElement;
let outbox: OutboxState | null = null;

beforeEach(() => {
  m.observation = "unknown";
  m.applied = 0;
  m.calls = [];
  outbox = null;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

async function settle() {
  for (let i = 0; i < 20; i++) {
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mount() {
  function Probe() {
    outbox = useOutbox({
      baseUrl: "https://identipet.example",
      role: "administrator",
      getToken: async () => "token",
      profileId: "staff",
      scope: { profileId: "staff", deployment: "https://identipet.example" },
    });
    return null;
  }
  await React.act(async () => root.render(React.createElement(Probe)));
  await settle();
}

describe("Sync now skips retry waits", () => {
  it("passes retryNow to every queue, records first, then photographs, then tag links", async () => {
    await mount();
    m.calls = [];
    await React.act(async () => void (await outbox!.syncNow({ retryNow: true })));
    expect(m.calls).toEqual([
      { queue: "records", retryNow: true },
      { queue: "photos", retryNow: true },
      { queue: "tagLinks", retryNow: true },
    ]);
  });

  it("an ordinary sync keeps the waits", async () => {
    await mount();
    m.calls = [];
    await React.act(async () => void (await outbox!.syncNow()));
    expect(m.calls).toEqual([
      { queue: "records", retryNow: false },
      { queue: "photos", retryNow: false },
      { queue: "tagLinks", retryNow: false },
    ]);
  });

  it("once records went through, photographs and tag links skip their waits too", async () => {
    await mount();
    m.calls = [];
    m.applied = 1;
    await React.act(async () => void (await outbox!.syncNow()));
    expect(m.calls).toEqual([
      { queue: "records", retryNow: false },
      { queue: "photos", retryNow: true },
      { queue: "tagLinks", retryNow: true },
    ]);
  });

  it("a reconnect skips waits", async () => {
    m.observation = "reachable";
    await mount();
    expect(m.calls[0]).toEqual({ queue: "records", retryNow: true });
  });

  it("Sync now pressed during a sync joins it, and its extra pass skips waits", async () => {
    await mount();
    m.calls = [];
    await React.act(async () => {
      const first = outbox!.syncNow();
      const joined = outbox!.syncNow({ retryNow: true });
      await Promise.all([first, joined]);
    });
    // One sync at a time: the press added a pass to the sync under way.
    expect(m.calls.filter((c) => c.queue === "records")).toEqual([
      { queue: "records", retryNow: false },
      { queue: "records", retryNow: true },
    ]);
  });
});
