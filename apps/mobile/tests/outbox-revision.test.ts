// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useOutbox } from "../src/useOutbox";

/**
 * Open lists re-read the register when `revision` moves. It moved only when a
 * sync landed records, so a tag numbered offline stayed under "Waiting to sync"
 * in Tag storage after the server had registered it (found on the A53): the
 * screen had re-read on reconnect, before the tag was sent.
 */

const m = vi.hoisted(() => ({
  numbered: 0,
  /** Tag links waiting; the send leaves `linksAfterSend` of them. */
  links: 0,
  linksAfterSend: 0,
  drainTagLinks: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({
  AppState: { addEventListener: () => ({ remove: () => undefined }) },
}));
vi.mock("../src/outbox", () => {
  const empty = { items: [], syncing: 0, needsAttention: 0 };
  return {
    appliedEntityIds: async () => new Map(),
    drain: async () => ({
      attempted: 0,
      applied: 0,
      duplicate: 0,
      failed: 0,
      rejected: 0,
      offline: false,
    }),
    snapshot: async () => empty,
    summarise: () => empty,
    workScope: () => ({ profileId: "staff", deployment: "https://identipet.example" }),
  };
});
vi.mock("../src/photos", () => ({
  drainPhotos: async () => ({ uploaded: 0 }),
  pendingPhotos: async () => [],
}));
vi.mock("../src/queue-owner", () => ({
  queueOwner: () => undefined,
  sendableBy: () => true,
}));
vi.mock("../src/tag-links", () => ({
  drainTagLinks: m.drainTagLinks,
  tagLinks: async () =>
    Array.from({ length: m.links }, () => ({ status: "pending", owner: undefined })),
}));
vi.mock("../src/offline-tags", () => ({
  drainOfflineTags: async () => m.numbered,
  offlineTags: async () => [],
}));
vi.mock("../src/stock-cache", () => ({ refreshStockQuietly: async () => undefined }));
vi.mock("../src/perf", () => ({
  beginAttempt: () => null,
  complete: () => undefined,
  drainPerformance: async () => undefined,
}));
vi.mock("../src/connectivity", () => ({
  useNetwork: () => ({ online: true, observation: "reachable" }),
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

beforeEach(() => {
  m.numbered = 0;
  m.links = 0;
  m.linksAfterSend = 0;
  m.drainTagLinks.mockReset();
  m.drainTagLinks.mockImplementation(async () => {
    m.links = m.linksAfterSend;
  });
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

/** Mount the hook, let the reconnect sync finish, and return the revision. */
async function revisionAfterReconnectSync(): Promise<number> {
  let revision = -1;
  function Probe() {
    const outbox = useOutbox({
      baseUrl: "https://identipet.example",
      role: "administrator",
      getToken: async () => "token",
      profileId: "staff",
      scope: { profileId: "staff", deployment: "https://identipet.example" },
    });
    revision = outbox.revision;
    return null;
  }
  await React.act(async () => root.render(React.createElement(Probe)));
  for (let i = 0; i < 20; i++) {
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  return revision;
}

describe("Open lists re-read after a sync", () => {
  it("moves the revision once more when tags numbered offline are registered", async () => {
    const baseline = await revisionAfterReconnectSync();
    await React.act(async () => root.unmount());
    root = createRoot(box);

    m.numbered = 1;
    expect(await revisionAfterReconnectSync()).toBe(baseline + 1);
  });

  it("moves the revision when a queued tag link leaves the queue", async () => {
    const baseline = await revisionAfterReconnectSync();
    await React.act(async () => root.unmount());
    root = createRoot(box);

    // One link waiting before the send, none after it.
    m.links = 1;
    m.linksAfterSend = 0;
    expect(await revisionAfterReconnectSync()).toBe(baseline + 1);
    expect(m.drainTagLinks).toHaveBeenCalled();
  });

  it("does not move it for a tag link still waiting for its retry", async () => {
    const baseline = await revisionAfterReconnectSync();
    await React.act(async () => root.unmount());
    root = createRoot(box);

    m.links = 1;
    m.linksAfterSend = 1;
    expect(await revisionAfterReconnectSync()).toBe(baseline);
  });
});
