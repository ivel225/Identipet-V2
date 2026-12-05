import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OWNER_PAYLOAD,
  applied,
  petPayload,
  syncServer,
  testCipher,
  uuid,
} from "./helpers/offline";

/**
 * The offline outbox, version 2.
 *
 * One rule sits underneath all of these: **a capture is never lost**, and a
 * retry never creates a second record. On top of those, version 2 adds: Synced
 * only with a stored receipt, attempts counted once per dispatch before the
 * request leaves, children held behind a parent that is not settled, one drain
 * per account, a bad item isolated from good ones, and every account's queue
 * sealed apart from every other's.
 */

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));

let uuidCounter = 0;
vi.mock("expo-crypto", () => ({ randomUUID: () => uuid(++uuidCounter) }));

const ANA = { profileId: "ana", deployment: "https://identipet.example" };
const LITO = { profileId: "lito", deployment: "https://identipet.example" };
const BASE = { baseUrl: "https://identipet.example", role: "field_personnel" as const };

type Outbox = typeof import("../src/outbox");
let ob: Outbox;
let cipher = testCipher();

async function load(): Promise<Outbox> {
  vi.resetModules();
  const vault = await import("../src/vault");
  vault.setCipher(cipher);
  return import("../src/outbox");
}

async function writeQueue(items: unknown[]) {
  const vault = await import("../src/vault");
  await vault.vaultWrite(ANA, "outbox.v2", items);
}

beforeEach(async () => {
  storage.clear();
  uuidCounter = 0;
  cipher = testCipher();
  vi.unstubAllGlobals();
  ob = await load();
});

const owner = () => ({ entity: "owner_draft", payload: { ...OWNER_PAYLOAD } }) as const;
const petOf = (household: string, name?: string) =>
  ({
    entity: "pet_draft",
    ownerClientOperationId: household,
    payload: { ...petPayload(name) },
  }) as never;
const scan = () =>
  ({ entity: "scan_event", payload: { method: "nfc", outcome: "unresolved_offline" } }) as const;

function serve(answer: Parameters<typeof syncServer>[0]) {
  const server = syncServer(answer);
  vi.stubGlobal("fetch", vi.fn(server.fetchMock));
  return server;
}

const sent = (server: ReturnType<typeof syncServer>) =>
  server.calls.flatMap((c) => c.ops.map((o) => o.clientOperationId));

const plain = (status: number, headers: Record<string, string> = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: (h: string) => headers[h] ?? null },
  json: async () => ({}),
});

describe("saving a capture", () => {
  it("is durable, with its save and queue times, before it returns", async () => {
    const saved = await ob.save(owner(), { scope: ANA });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.operation.clientOperationId).toBe(saved.clientOperationId);
    expect(item?.state).toBe("pending");
    expect(item?.localSavedAt).toBe(saved.localSavedAt);
    expect(item?.queuedAt).toBe(saved.localSavedAt);
    expect(item?.attempts).toBe(0);
  });

  it("refuses an invalid capture and saves nothing", async () => {
    await expect(
      ob.save({ entity: "pet_draft", payload: { ...petPayload() } } as never, { scope: ANA }),
    ).rejects.toBeInstanceOf(ob.CaptureNotSaved);
    expect((await ob.snapshot(ANA)).items).toHaveLength(0);
  });

  it("reports a storage failure instead of claiming a save", async () => {
    const original = cipher.seal;
    cipher.seal = async () => {
      throw new Error("disk full");
    };
    await expect(ob.save(owner(), { scope: ANA })).rejects.toMatchObject({ cause: "storage" });
    cipher.seal = original;
    expect((await ob.snapshot(ANA)).items).toHaveLength(0);
  });

  it("stores the queue sealed, so a phone number is not in app storage in the clear", async () => {
    await ob.save(owner(), { scope: ANA });
    expect([...storage.values()].join("\n")).not.toContain("09171234567");
  });

  it("keeps each account's captures apart", async () => {
    await ob.save(owner(), { scope: ANA });
    expect((await ob.snapshot(LITO)).items).toHaveLength(0);
    expect((await ob.snapshot(ANA)).items).toHaveLength(1);
  });

  it("marks the save time unknown when a crash hid it, and keeps the capture", async () => {
    // A crash between the capture write and its timestamp write.
    await writeQueue([
      {
        version: 2,
        operation: { clientOperationId: uuid(90), capturedAt: 1, ...owner() },
        state: "pending",
        attempts: 0,
        attemptLog: [],
        nextAttemptAt: 0,
        localSavedAt: null,
        queuedAt: null,
      },
    ]);
    ob = await load(); // a new process
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.localSavedAtUnknown).toBe(true);
    expect(item?.localSavedAt).toBeNull();
  });
});

describe("sending", () => {
  it("is Synced only with a receipt, keeping the server's id and persistence time", async () => {
    const { clientOperationId } = await ob.save(owner(), { scope: ANA });
    serve(() => applied("server-1"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.state).toBe("synced");
    expect(item?.entityId).toBe("server-1");
    expect(item?.receipt).toMatchObject({
      persistedAt: "2026-11-23T04:00:00.000Z",
      status: "applied",
    });
    expect(item?.cloudAckReceivedAt).toBeTruthy();
    expect(item?.attempts).toBe(1);
    expect((await ob.appliedEntityIds(ANA)).get(clientOperationId)).toBe("server-1");
  });

  it("reuses the same id on every retry, and counts each dispatch once", async () => {
    const { clientOperationId } = await ob.save(owner(), { scope: ANA });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    let [item] = (await ob.snapshot(ANA)).items;
    expect(item?.state).toBe("failed");
    expect(item?.reason).toBe("uncertain");
    expect(item?.attempts).toBe(1);

    // Backoff elapsed; the answer to the first attempt was lost after commit.
    const stored = await ob.storedItems(ANA);
    stored[0]!.nextAttemptAt = 0;
    await writeQueue(stored);
    const server = serve(() => ({
      status: "duplicate",
      entityId: "server-1",
      persistedAt: "2026-11-23T03:59:00.000Z",
      profileId: "ana",
    }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    [item] = (await ob.snapshot(ANA)).items;
    expect(sent(server)).toEqual([clientOperationId]);
    expect(item?.state).toBe("synced");
    expect(item?.attempts).toBe(2);
    // The ORIGINAL persistence time, from the duplicate.
    expect(item?.receipt?.persistedAt).toBe("2026-11-23T03:59:00.000Z");
  });

  it("does not mark a duplicate Synced without a persistence time; looks the receipt up", async () => {
    await ob.save(owner(), { scope: ANA });
    serve(() => ({ status: "duplicate", entityId: "server-1" }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    let [item] = (await ob.snapshot(ANA)).items;
    expect(item?.state).toBe("syncing");
    expect(item?.reason).toBe("awaiting_receipt");

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        if (!url.endsWith("/api/sync/receipts")) throw new Error("unexpected");
        const ids = JSON.parse(init.body).clientOperationIds as string[];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            receipts: ids.map((id) => ({
              clientOperationId: id,
              status: "applied",
              entityId: "server-1",
              persistedAt: "2026-11-23T03:58:00.000Z",
              entity: "owner_draft",
            })),
          }),
        };
      }),
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    [item] = (await ob.snapshot(ANA)).items;
    expect(item?.state).toBe("synced");
    expect(item?.receipt?.evidence).toBe("lookup");
    expect(item?.receipt?.persistedAt).toBe("2026-11-23T03:58:00.000Z");
  });

  it("refuses a receipt that names another account", async () => {
    await ob.save(owner(), { scope: ANA });
    serve(() => applied("server-1", "lito"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.state).toBe("failed");
    expect(item?.reason).toBe("receipt_scope_mismatch");
  });

  it("waits for a credential without spending an attempt", async () => {
    await ob.save(owner(), { scope: ANA });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await ob.drain({ ...BASE, scope: ANA, accessToken: null, requireCredential: true });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(fetchMock).not.toHaveBeenCalled();
    expect(item?.attempts).toBe(0);
    expect(item?.reason).toBe("waiting_credentials");
  });

  it("a late failure cannot undo a receipt", async () => {
    await ob.save(owner(), { scope: ANA });
    serve(() => applied("server-1"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    // Any later answer for the same id is ignored once Synced.
    const items = await ob.storedItems(ANA);
    items[0]!.nextAttemptAt = 0;
    await writeQueue(items);
    const server = serve(() => ({ status: "failed", reason: "late", reasonCode: "server_error" }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(server)).toEqual([]); // nothing Synced is sent again
    expect((await ob.snapshot(ANA)).items[0]?.state).toBe("synced");
  });
});

describe("one drain per account", () => {
  it("joins concurrent triggers into a single dispatch", async () => {
    await ob.save(owner(), { scope: ANA });
    const server = serve(() => applied("server-1"));
    await Promise.all([
      ob.drain({ ...BASE, scope: ANA, accessToken: "t" }),
      ob.drain({ ...BASE, scope: ANA, accessToken: "t" }),
      ob.drain({ ...BASE, scope: ANA, accessToken: "t" }),
    ]);
    expect(sent(server)).toHaveLength(1);
    expect((await ob.snapshot(ANA)).items[0]?.attempts).toBe(1);
  });

  it("keeps a capture made while a drain is in flight", async () => {
    await ob.save(owner(), { scope: ANA });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const server = syncServer(() => applied("server-x"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        await gate;
        return server.fetchMock(url, init);
      }),
    );
    const draining = ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await new Promise((r) => setTimeout(r, 0));
    await ob.save(owner(), { scope: ANA });
    release();
    await draining;
    const items = (await ob.snapshot(ANA)).items;
    expect(items).toHaveLength(2);
    // The joined extra pass sent the late one too, automatically.
    expect(items.every((i) => i.state === "synced")).toBe(true);
  });
});

describe("a capture during a sync that fails", () => {
  it("survives the failed sync", async () => {
    await ob.save(owner(), { scope: ANA });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await gate;
        throw new Error("network down");
      }),
    );
    const draining = ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await new Promise((r) => setTimeout(r, 0));
    await ob.save(owner(), { scope: ANA });
    release();
    await draining;
    expect((await ob.snapshot(ANA)).items).toHaveLength(2);
  });
});

describe("parents and children", () => {
  it("sends a pet in the same batch right after its pending household", async () => {
    const household = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const pet = (await ob.save(petOf(household), { scope: ANA })).clientOperationId;
    const server = serve(() => applied("s"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(server)).toEqual([household, pet]);
  });

  it("holds the pet back, without spending its attempts, while the household backs off", async () => {
    const household = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const pet = (await ob.save(petOf(household), { scope: ANA })).clientOperationId;
    serve((op) =>
      op.clientOperationId === household
        ? { status: "failed", reason: "busy", reasonCode: "server_error" }
        : { status: "failed", reason: "parent failed", reasonCode: "parent_retryable" },
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const server = serve(() => applied("s"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" }); // household still backing off
    expect(sent(server)).toEqual([]);
    const child = (await ob.snapshot(ANA)).items.find(
      (i) => i.operation.clientOperationId === pet,
    )!;
    expect(child.attempts).toBe(1); // only the one real dispatch
    expect(child.reason).toBe("waiting_parent");
    expect(child.needsAttention).toBeFalsy(); // recoverable, not invalid
  });

  it("marks the pet blocked when its household needs attention, and keeps it", async () => {
    const household = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const pet = (await ob.save(petOf(household), { scope: ANA })).clientOperationId;
    serve((op) =>
      op.clientOperationId === household
        ? { status: "rejected", reason: "bad", reasonCode: "invalid_payload" }
        : { status: "failed", reason: "parent", reasonCode: "parent_pending" },
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const child = (await ob.snapshot(ANA)).items.find(
      (i) => i.operation.clientOperationId === pet,
    )!;
    expect(child.reason).toBe("parent_rejected");
    expect(child.state).toBe("failed");
  });
});

describe("a malformed item next to valid ones", () => {
  it("is isolated when the server refuses the whole batch, and the others still land", async () => {
    const a = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const b = (await ob.save(scan(), { scope: ANA })).clientOperationId;
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        calls += 1;
        const ops = JSON.parse(init.body).operations as { clientOperationId: string }[];
        if (ops.length > 1 || ops[0]!.clientOperationId === b) return plain(400);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({ outcomes: [{ clientOperationId: a, ...applied("s-a") }] }),
        };
      }),
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(calls).toBeGreaterThanOrEqual(3);
    const items = (await ob.snapshot(ANA)).items;
    expect(items.find((i) => i.operation.clientOperationId === a)?.state).toBe("synced");
    const bad = items.find((i) => i.operation.clientOperationId === b)!;
    expect(bad.state).toBe("failed");
    expect(bad.needsAttention).toBe(true);
    expect(bad.reason).toBe("invalid_payload");
  });

  it("is caught on the phone and never sent when it fails validation there", async () => {
    await writeQueue([
      {
        version: 2,
        operation: {
          clientOperationId: "not-a-uuid",
          entity: "owner_draft",
          capturedAt: 1,
          payload: {},
        },
        state: "pending",
        attempts: 0,
        attemptLog: [],
        nextAttemptAt: 0,
        localSavedAt: null,
        queuedAt: null,
      },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await ob.snapshot(ANA)).items[0]?.reason).toBe("invalid_payload");
  });

  it("holds a waiting animal saved as Unknown for Fix and resend, with sex to choose", async () => {
    const PET = "a1b2c3d4-0000-4000-8000-000000000001";
    const HOUSEHOLD = "a1b2c3d4-0000-4000-8000-000000000002";
    await writeQueue([
      {
        version: 2,
        operation: {
          clientOperationId: PET,
          entity: "pet_draft",
          capturedAt: 1,
          ownerClientOperationId: HOUSEHOLD,
          payload: { ...petPayload("Bantay"), sex: "unknown" },
        },
        state: "pending",
        attempts: 0,
        attemptLog: [],
        nextAttemptAt: 0,
        localSavedAt: null,
        queuedAt: null,
      },
    ]);
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(fetchMock).not.toHaveBeenCalled();
    const item = (await ob.snapshot(ANA)).items[0]!;
    expect(item.state).toBe("failed");
    expect(item.needsAttention).toBe(true);
    expect(item.reason).toBe("invalid_payload");
    expect(item.lastError).toContain("Choose Male or Female.");
    const { canCorrect } = await import("../src/field-access-copy");
    expect(canCorrect(item)).toBe(true);
  });

  it("honours the server's rate limit", async () => {
    await ob.save(owner(), { scope: ANA });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => plain(429, { "retry-after": "30" })),
    );
    const before = Date.now();
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.reason).toBe("rate_limited");
    expect(item!.nextAttemptAt).toBeGreaterThanOrEqual(before + 30_000);
  });
});

describe("a restart mid-request", () => {
  it("records the attempt as interrupted and retries with the same id", async () => {
    const { clientOperationId } = await ob.save(owner(), { scope: ANA });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => new Promise(() => undefined)),
    ); // never answers
    void ob.drain({ ...BASE, scope: ANA, accessToken: "t", timeoutMs: 60_000 });
    await new Promise((r) => setTimeout(r, 20));
    ob = await load(); // the app was killed
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.attempts).toBe(1);
    expect(item?.state).toBe("failed");
    expect(item?.reason).toBe("uncertain");
    expect(item?.attemptLog[0]?.result).toBe("interrupted");

    const server = serve(() => ({
      status: "duplicate",
      entityId: "s-1",
      persistedAt: "2026-11-23T04:00:00.000Z",
      profileId: "ana",
    }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(server)).toEqual([clientOperationId]);
    expect((await ob.snapshot(ANA)).items[0]?.state).toBe("synced");
  });
});

describe("discarding", () => {
  it("takes a household's queued animals with it", async () => {
    const household = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    await ob.save(petOf(household), { scope: ANA });
    expect(await ob.discard(household, ANA)).toMatchObject({ kind: "discarded", count: 2 });
    expect((await ob.snapshot(ANA)).items).toHaveLength(0);
  });

  it("refuses while a sent item has no answer yet", async () => {
    const { clientOperationId } = await ob.save(owner(), { scope: ANA });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("lost");
      }),
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(await ob.discard(clientOperationId, ANA)).toEqual({ kind: "sending" });
    expect((await ob.snapshot(ANA)).items).toHaveLength(1);
  });

  it("refuses what already reached the server", async () => {
    const { clientOperationId } = await ob.save(owner(), { scope: ANA });
    serve(() => applied("s"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(await ob.discard(clientOperationId, ANA)).toEqual({ kind: "sent" });
  });
});

describe("corrections", () => {
  it("keeps the failed original and links the correction both ways", async () => {
    const original = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    serve(() => ({ status: "rejected", reason: "bad", reasonCode: "invalid_payload" }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const fixed = await ob.resubmitCorrected(original, owner(), ANA);
    const items = (await ob.snapshot(ANA)).items;
    const old = items.find((i) => i.operation.clientOperationId === original)!;
    expect(old.correctedBy).toBe(fixed.clientOperationId);
    expect(old.state).toBe("failed");
    expect(
      items.find((i) => i.operation.clientOperationId === fixed.clientOperationId)?.correctionOf,
    ).toBe(original);
  });
});

describe("tidying", () => {
  it("keeps Synced items a reconnect run or a photograph still needs", async () => {
    const a = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const b = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const c = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    serve(() => applied("s"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await ob.clearCompleted(new Set([a]), ANA, new Set([b]));
    const ids = (await ob.snapshot(ANA)).items.map((i) => i.operation.clientOperationId);
    expect(ids).toEqual([a, b]);
    expect(ids).not.toContain(c);
  });

  it("uploads only timing metadata, including logs for already-cleared work", async () => {
    const scope = await import("../src/scope");
    const runs = await import("../src/sync-runs");
    const { sendSyncLogs } = await import("../src/sync-log-upload");
    scope.setActiveScope(ANA);
    const { clientOperationId } = await ob.save(owner(), { scope: ANA });
    await ob.save(scan(), { scope: LITO });
    await runs.observe(ANA, "offline", (await ob.snapshot(ANA)).items);
    await runs.observe(ANA, "reachable", (await ob.snapshot(ANA)).items);
    serve(() => applied("internal-server-record-id"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await runs.update(ANA, (await ob.snapshot(ANA)).items, true);
    await ob.clearCompleted(new Set(), ANA);
    expect((await ob.snapshot(ANA)).items).toHaveLength(0);

    const upload = vi.fn(async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ received: body.entries.length }));
    });
    vi.stubGlobal("fetch", upload);
    expect(await sendSyncLogs(ANA, BASE.role, "test-token")).toBe(2);
    expect(await sendSyncLogs(ANA, BASE.role, "test-token")).toBe(0);
    expect(upload).toHaveBeenCalledTimes(1);
    const [url, init] = upload.mock.calls[0]!;
    expect(url).toBe(`${ANA.deployment}/api/sync-logs`);
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-token" });
    const body = String(init.body);
    expect(JSON.parse(body).entries).toMatchObject([
      {
        log_kind: "run",
        status: "complete",
        backlog_count: 1,
        confirmed_count: 1,
        attempt_count: 1,
      },
      {
        log_kind: "operation",
        entry_id: clientOperationId,
        entity: "owner_draft",
        status: "synced",
        attempt_count: 1,
      },
    ]);
    for (const privateValue of [
      OWNER_PAYLOAD.contactNumber,
      OWNER_PAYLOAD.addressLine,
      "internal-server-record-id",
      "payload",
    ]) {
      expect(body).not.toContain(privateValue);
    }
    await expect(sendSyncLogs(LITO, BASE.role, "test-token")).rejects.toThrow("Sign in");
  });

  it("retries an unconfirmed upload and sends changed log entries only", async () => {
    const { setActiveScope } = await import("../src/scope");
    const { setClockForTests } = await import("../src/clock");
    const { sendSyncLogs } = await import("../src/sync-log-upload");
    let now = 100;
    setClockForTests({ mono: () => now });
    setActiveScope(ANA);
    const first = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const upload = vi.fn(async (_url: string, init: RequestInit) => {
      const { entries } = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ received: entries.length }));
    });
    upload.mockResolvedValueOnce(new Response(null, { status: 503 }));
    vi.stubGlobal("fetch", upload);

    await expect(sendSyncLogs(ANA, BASE.role, "test-token")).rejects.toThrow();
    expect(await sendSyncLogs(ANA, BASE.role, "test-token")).toBe(0);
    expect(upload).toHaveBeenCalledTimes(1);

    now += 60_000;
    expect(await sendSyncLogs(ANA, BASE.role, "test-token")).toBe(1);
    expect(JSON.parse(String(upload.mock.calls[1]?.[1].body)).entries[0].entry_id).toBe(first);

    const second = (await ob.save(scan(), { scope: ANA })).clientOperationId;
    expect(await sendSyncLogs(ANA, BASE.role, "test-token")).toBe(1);
    const { entries } = JSON.parse(String(upload.mock.calls[2]?.[1].body));
    expect(entries.map((entry: { entry_id: string }) => entry.entry_id)).toEqual([second]);
  });
});

describe("the version 1 queue", () => {
  it("moves into each owner's sealed queue with counts kept and timestamps unknown", async () => {
    const ana = { profileId: "ana", baseUrl: "https://identipet.example", displayName: "Ana" };
    const lito = { profileId: "lito", baseUrl: "https://identipet.example", displayName: "Lito" };
    const legacy = [
      {
        operation: {
          clientOperationId: uuid(101),
          entity: "owner_draft",
          capturedAt: 1,
          payload: { ...OWNER_PAYLOAD },
        },
        owner: ana,
        status: "failed",
        attempts: 3,
        nextAttemptAt: 0,
      },
      {
        operation: {
          clientOperationId: uuid(102),
          entity: "pet_draft",
          capturedAt: 2,
          ownerClientOperationId: uuid(101),
          payload: { ...petPayload() },
        },
        owner: ana,
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
      },
      {
        operation: {
          clientOperationId: uuid(103),
          entity: "owner_draft",
          capturedAt: 3,
          payload: { ...OWNER_PAYLOAD },
        },
        owner: lito,
        status: "done",
        attempts: 1,
        nextAttemptAt: 0,
        entityId: "server-103",
      },
      {
        operation: {
          clientOperationId: uuid(104),
          entity: "owner_draft",
          capturedAt: 4,
          payload: { ...OWNER_PAYLOAD },
        },
        owner: ana,
        status: "rejected",
        attempts: 2,
        nextAttemptAt: 0,
        lastError: "Bad",
      },
    ];
    storage.set("identipet.outbox.v1", JSON.stringify(legacy));
    ob = await load();

    const mine = (await ob.snapshot(ANA)).items;
    expect(mine.map((i) => i.operation.clientOperationId)).toEqual([
      uuid(101),
      uuid(102),
      uuid(104),
    ]);
    expect(mine[0]).toMatchObject({
      state: "failed",
      attempts: 3,
      legacy: true,
      localSavedAt: null,
      localSavedAtUnknown: true,
    });
    expect(mine[1]?.operation).toMatchObject({ ownerClientOperationId: uuid(101) });
    expect(mine[2]).toMatchObject({
      state: "failed",
      needsAttention: true,
      reason: "legacy_rejected",
    });

    const theirs = (await ob.snapshot(LITO)).items;
    expect(theirs[0]).toMatchObject({ state: "synced", entityId: "server-103" });
    expect(theirs[0]?.receipt?.evidence).toBe("legacy");

    expect(storage.has("identipet.outbox.v1")).toBe(false);
    expect([...storage.values()].join("\n")).not.toContain("09171234567");
  });
});

describe("unreadable stored work", () => {
  it("is preserved, sealed, and reported, and new work is saved beside it", async () => {
    await ob.save(owner(), { scope: ANA });
    const key = [...storage.keys()].find((k) => k.endsWith(".outbox.v2"))!;
    storage.set(key, storage.get(key)!.replace(/:.*/, ":!!!"));
    ob = await load();
    const snap = await ob.snapshot(ANA);
    expect(snap.storageProblem).toBeTruthy();
    expect([...storage.keys()].filter((k) => k.includes(".outbox.v2.unreadable."))).toHaveLength(1);
    await ob.save(owner(), { scope: ANA });
    expect((await ob.snapshot(ANA)).items).toHaveLength(1);
    expect([...storage.keys()].filter((k) => k.includes(".outbox.v2.unreadable."))).toHaveLength(1);
  });
});

describe("scan logs", () => {
  it("carry no tag identifier, animal or token", async () => {
    await ob.save(scan(), { scope: ANA, clientOperationId: uuid(500) });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.operation).toEqual({
      clientOperationId: uuid(500),
      entity: "scan_event",
      capturedAt: expect.any(Number),
      payload: { method: "nfc", outcome: "unresolved_offline" },
    });
    expect(JSON.stringify(item)).not.toMatch(/identipet:v1:/);
  });

  it("are saved once for one event id", async () => {
    await ob.save(scan(), { scope: ANA, clientOperationId: uuid(500) });
    await ob.save(scan(), { scope: ANA, clientOperationId: uuid(500) });
    expect((await ob.snapshot(ANA)).items).toHaveLength(1);
  });
});

describe("review fixes", () => {
  it("does not claim a save time it could not store", async () => {
    const original = cipher.seal;
    let calls = 0;
    cipher.seal = async (scope, text) => {
      calls += 1;
      if (calls === 2) throw new Error("disk full on the timestamp write");
      return original(scope, text);
    };
    const saved = await ob.save(owner(), { scope: ANA });
    cipher.seal = original;
    expect(saved.localSavedAt).toBeNull();
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.operation.clientOperationId).toBe(saved.clientOperationId);
  });

  it("retries a legacy migration that failed, instead of skipping it for the process", async () => {
    storage.set(
      "identipet.outbox.v1",
      JSON.stringify([
        {
          operation: {
            clientOperationId: uuid(201),
            entity: "owner_draft",
            capturedAt: 1,
            payload: { ...OWNER_PAYLOAD },
          },
          status: "pending",
          attempts: 0,
          nextAttemptAt: 0,
        },
      ]),
    );
    ob = await load();
    const original = cipher.seal;
    cipher.seal = async () => {
      throw new Error("keystore busy");
    };
    await ob.snapshot(ANA).catch(() => undefined);
    cipher.seal = original;
    expect(storage.has("identipet.outbox.v1")).toBe(true); // nothing lost
    const items = (await ob.snapshot(ANA)).items;
    expect(items.map((i) => i.operation.clientOperationId)).toEqual([uuid(201)]);
    expect(storage.has("identipet.outbox.v1")).toBe(false);
  });

  it("keeps an unreadable legacy queue sealed, not in the clear", async () => {
    storage.set("identipet.outbox.v1", "{not json 09171234567");
    ob = await load();
    await ob.snapshot(ANA);
    expect(storage.has("identipet.outbox.v1")).toBe(false);
    expect([...storage.keys()].some((k) => k.includes("outbox.v1.unreadable."))).toBe(true);
    expect([...storage.values()].join("\n")).not.toContain("09171234567");
  });
});

describe("fix and resend", () => {
  it("moves a refused household's waiting animals onto the correction and unblocks them", async () => {
    const household = (await ob.save(owner(), { scope: ANA })).clientOperationId;
    const pet = (await ob.save(petOf(household), { scope: ANA })).clientOperationId;
    serve((op) =>
      op.clientOperationId === household
        ? { status: "rejected", reason: "bad", reasonCode: "invalid_payload" }
        : { status: "failed", reason: "parent", reasonCode: "parent_pending" },
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    let child = (await ob.snapshot(ANA)).items.find((i) => i.operation.clientOperationId === pet)!;
    expect(child.reason).toBe("parent_rejected");

    const fixed = await ob.resubmitCorrected(household, owner(), ANA);
    const snap = await ob.snapshot(ANA);
    child = snap.items.find((i) => i.operation.clientOperationId === pet)!;
    expect((child.operation as { ownerClientOperationId?: string }).ownerClientOperationId).toBe(
      fixed.clientOperationId,
    );
    expect(child.state).toBe("pending");
    expect(child.needsAttention).toBeFalsy();
    // The corrected original no longer counts as needing attention.
    expect(snap.needsAttention).toBe(0);

    const server = serve(() => applied("s"));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(server)).toEqual([fixed.clientOperationId, pet]);
  });
});

describe("offline edits and archives of register records", () => {
  const PET = "00000000-0000-4000-8000-0000000000aa";

  it("chains the base version of a second change to the same record", async () => {
    await ob.queueRecordChange(
      { entity: "pet_update", petId: PET, payload: { name: "Bantay II" } } as never,
      4,
      ANA,
      "Bantay",
    );
    await ob.queueRecordChange({ entity: "pet_archive", petId: PET, payload: {} } as never, 4, ANA);
    const ops = (await ob.snapshot(ANA)).items.map((i) => i.operation as { baseVersion?: number });
    expect(ops.map((o) => o.baseVersion)).toEqual([4, 5]);
    expect((await ob.snapshot(ANA)).items[0]?.subjectName).toBe("Bantay");
    expect(await ob.pendingRecordChanges("pet", PET, ANA)).toHaveLength(2);
  });

  it("keeps the new version on success, and the register's version on a conflict", async () => {
    const a = await ob.queueRecordChange(
      { entity: "pet_update", petId: PET, payload: { breed: "Aspin" } } as never,
      4,
      ANA,
    );
    serve(() => ({ ...applied(PET), version: 5 }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect((await ob.snapshot(ANA)).items[0]).toMatchObject({ state: "synced", recordVersion: 5 });

    const b = await ob.queueRecordChange(
      { entity: "pet_update", petId: PET, payload: { color: "brown" } } as never,
      4, // a stale copy
      ANA,
    );
    serve(() => ({
      status: "rejected",
      reason: "This record changed since it was saved on the phone.",
      reasonCode: "conflict",
      currentVersion: 7,
    }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const stale = (await ob.snapshot(ANA)).items.find(
      (i) => i.operation.clientOperationId === b.clientOperationId,
    )!;
    expect(stale).toMatchObject({
      state: "failed",
      needsAttention: true,
      reason: "conflict",
      currentVersion: 7,
    });
    expect(a.clientOperationId).not.toBe(b.clientOperationId);
  });

  it("refuses an empty edit on the phone", async () => {
    await expect(
      ob.queueRecordChange({ entity: "pet_update", petId: PET, payload: {} } as never, 4, ANA),
    ).rejects.toBeInstanceOf(ob.CaptureNotSaved);
  });
});

describe("deferred identification of an offline scan", () => {
  it("carries a fingerprint, never the token, and keeps the server's identification", async () => {
    const digest = "a".repeat(64);
    await ob.save(
      {
        entity: "scan_event",
        payload: { method: "nfc", outcome: "unresolved_offline", tokenDigest: digest },
      },
      { scope: ANA, clientOperationId: uuid(700) },
    );
    serve(() => ({
      ...applied("scan-1"),
      identification: {
        result: "known",
        pet: {
          petId: "p-1",
          name: "Bantay",
          species: "dog",
          breed: null,
          color: null,
          distinguishingMarks: null,
          registrationStatus: "verified",
          vaccinationStanding: "current",
          owner: null,
        },
      },
    }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const [item] = (await ob.snapshot(ANA)).items;
    expect(item?.identification).toMatchObject({ result: "known", pet: { name: "Bantay" } });
    expect(JSON.stringify(item)).not.toMatch(/identipet:v1:/);
  });
});

describe("changes to one record, in order (review fix)", () => {
  const PET = "00000000-0000-4000-8000-0000000000bb";
  const edit = (payload: object) => ({ entity: "pet_update", petId: PET, payload }) as never;

  it("holds a later change, at no cost, while the earlier one backs off", async () => {
    await ob.queueRecordChange(edit({ name: "A" }), 4, ANA);
    const second = await ob.queueRecordChange(edit({ breed: "B" }), 4, ANA);
    serve(() => ({ status: "failed", reason: "busy", reasonCode: "server_error" }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const server = serve(() => applied(PET));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" }); // first still backing off
    expect(sent(server)).toEqual([]);
    const later = (await ob.snapshot(ANA)).items.find(
      (i) => i.operation.clientOperationId === second.clientOperationId,
    )!;
    expect(later.reason).toBe("waiting_earlier_change");
    expect(later.attempts).toBe(1); // only the batch it was first sent in
  });

  it("marks a later change when the earlier one is refused", async () => {
    await ob.queueRecordChange(edit({ name: "A" }), 4, ANA);
    const second = await ob.queueRecordChange(edit({ breed: "B" }), 4, ANA);
    serve((op) =>
      (op as { baseVersion?: number }).baseVersion === 4
        ? { status: "rejected", reason: "stale", reasonCode: "conflict", currentVersion: 6 }
        : { status: "failed", reason: "busy", reasonCode: "server_error" },
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const later = (await ob.snapshot(ANA)).items.find(
      (i) => i.operation.clientOperationId === second.clientOperationId,
    )!;
    expect(later).toMatchObject({
      state: "failed",
      needsAttention: true,
      reason: "earlier_change_rejected",
    });
  });

  it("starts a new change from the version an applied one produced", async () => {
    await ob.queueRecordChange(edit({ name: "A" }), 4, ANA);
    serve(() => ({ ...applied(PET), version: 5 }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    // The saved copy still says 4; the applied receipt says 5.
    await ob.queueRecordChange(edit({ breed: "B" }), 4, ANA);
    const ops = (await ob.snapshot(ANA)).items.map(
      (i) => (i.operation as { baseVersion: number }).baseVersion,
    );
    expect(ops).toEqual([4, 5]);
  });

  it("marks forbidden offline registrations as needing attention without retrying while still syncing scan_event", async () => {
    const ownerOpId = uuid(901);
    const petOpId = uuid(902);
    const locOpId = uuid(903);
    const scanOpId = uuid(904);
    const forbiddenMessage = "You do not have permission to register owners or pets.";

    await ob.save(
      { entity: "owner_draft", payload: { ...OWNER_PAYLOAD } },
      { scope: ANA, clientOperationId: ownerOpId, capturedAt: 1000 },
    );
    await ob.save(
      { entity: "pet_draft", ownerClientOperationId: ownerOpId, payload: petPayload("Bantay") },
      { scope: ANA, clientOperationId: petOpId, capturedAt: 1001 },
    );
    await ob.save(
      {
        entity: "household_location",
        ownerClientOperationId: ownerOpId,
        payload: {
          latitude: 8.4542,
          longitude: 124.6319,
          accuracyM: 8,
          source: "device_gps",
          consentGiven: true,
        },
      },
      { scope: ANA, clientOperationId: locOpId, capturedAt: 1002 },
    );
    await ob.save(
      {
        entity: "scan_event",
        payload: { method: "nfc", outcome: "unresolved_offline", tokenDigest: "a".repeat(64) },
      },
      { scope: ANA, clientOperationId: scanOpId, capturedAt: 1003 },
    );

    const server = serve((op) =>
      op.entity === "scan_event"
        ? applied(uuid(905))
        : { status: "rejected", reasonCode: "forbidden", reason: forbiddenMessage },
    );

    const first = await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(first.rejected).toBe(3);
    expect(first.applied).toBe(1);

    const snapAfterFirst = await ob.snapshot(ANA);
    for (const id of [ownerOpId, petOpId, locOpId]) {
      const item = snapAfterFirst.items.find((i) => i.operation.clientOperationId === id);
      expect(item).toMatchObject({
        state: "failed",
        needsAttention: true,
        reason: "forbidden",
        lastError: forbiddenMessage,
      });
    }
    expect(
      snapAfterFirst.items.find((i) => i.operation.clientOperationId === scanOpId)?.state,
    ).toBe("synced");

    const retryServer = serve(() => applied(uuid(906)));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(retryServer)).toEqual([]);
    expect(sent(server).length).toBe(4);
  });

  it("explains parent_rejected children clearly when the parent owner_draft was forbidden", async () => {
    const ownerOpId = uuid(911);
    const childPetOpId = uuid(912);
    const forbiddenMessage = "You do not have permission to register owners or pets.";

    await ob.save(
      { entity: "owner_draft", payload: { ...OWNER_PAYLOAD } },
      { scope: ANA, clientOperationId: ownerOpId, capturedAt: 1000 },
    );
    serve(() => ({ status: "rejected", reasonCode: "forbidden", reason: forbiddenMessage }));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });

    await ob.save(
      { entity: "pet_draft", ownerClientOperationId: ownerOpId, payload: petPayload("Muning") },
      { scope: ANA, clientOperationId: childPetOpId, capturedAt: 1001 },
    );
    const secondServer = serve(() => applied(uuid(913)));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });

    expect(sent(secondServer)).toEqual([]);
    const child = (await ob.snapshot(ANA)).items.find(
      (i) => i.operation.clientOperationId === childPetOpId,
    );
    expect(child).toMatchObject({
      state: "failed",
      needsAttention: true,
      reason: "parent_rejected",
      lastError: `${forbiddenMessage} Discard the household in the Queue, or ask Veterinary Staff to register it.`,
    });
  });
});

describe("Sync now and retry times", () => {
  const offline = () =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Network request failed");
      }),
    );

  it("retryNow sends items waiting after a lost connection, household before its animal", async () => {
    const household = await ob.save(owner(), { scope: ANA });
    const pet = await ob.save(petOf(household.clientOperationId, "Bantay"), { scope: ANA });
    offline();
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const waiting = (await ob.snapshot(ANA)).items;
    expect(waiting.map((i) => i.reason)).toEqual(["uncertain", "uncertain"]);
    expect(waiting.every((i) => i.nextAttemptAt > Date.now())).toBe(true);

    const server = serve((op) => applied(`s-${op.clientOperationId.slice(-4)}`));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(server)).toEqual([]); // an ordinary sync still waits

    await ob.drain({ ...BASE, scope: ANA, accessToken: "t", retryNow: true });
    expect(sent(server)).toEqual([household.clientOperationId, pet.clientOperationId]);
    expect((await ob.snapshot(ANA)).items.map((i) => i.state)).toEqual(["synced", "synced"]);
  });

  it("keeps a wait the server asked for (429), and skips no other wait while it runs", async () => {
    const limited = await ob.save(owner(), { scope: ANA });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => plain(429, { "retry-after": "30" })),
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await ob.save(owner(), { scope: ANA });
    offline();
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });

    const server = serve((op) => applied(`s-${op.clientOperationId.slice(-4)}`));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t", retryNow: true });
    expect(sent(server)).toEqual([]);
    const items = (await ob.snapshot(ANA)).items;
    expect(
      items.find((i) => i.operation.clientOperationId === limited.clientOperationId)?.reason,
    ).toBe("rate_limited");
  });

  it("asks a server that is still down once per Sync now, not in a loop", async () => {
    await ob.save(owner(), { scope: ANA });
    offline();
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const down = vi.fn(async () => plain(503));
    vi.stubGlobal("fetch", down);

    await ob.drain({ ...BASE, scope: ANA, accessToken: "t", retryNow: true });
    expect(down).toHaveBeenCalledTimes(1);
    expect((await ob.snapshot(ANA)).items[0]?.reason).toBe("server_error");
  });

  it("after one item goes through, sends the ones still waiting at once", async () => {
    const earlier = await ob.save(owner(), { scope: ANA });
    offline();
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    const later = await ob.save(owner(), { scope: ANA });

    const server = serve((op) => applied(`s-${op.clientOperationId.slice(-4)}`));
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    expect(sent(server)).toEqual([later.clientOperationId, earlier.clientOperationId]);
    expect((await ob.snapshot(ANA)).items.map((i) => i.state)).toEqual(["synced", "synced"]);
  });
});

describe("Sync now pressed during a failing run", () => {
  it("adds a pass that skips waits, but never sends an item twice in that run", async () => {
    // A: waiting out a retry time after a lost connection.
    const waiting = await ob.save(owner(), { scope: ANA });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Network request failed");
      }),
    );
    await ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    // B: new, so due now.
    const fresh = await ob.save(owner(), { scope: ANA });

    // The server is down (503). The first request is held until Sync now is pressed.
    const sentIds: string[][] = [];
    const gate = Promise.withResolvers<void>();
    const reached = Promise.withResolvers<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: { body: string }) => {
        const ops = (JSON.parse(init.body) as { operations: { clientOperationId: string }[] })
          .operations;
        sentIds.push(ops.map((o) => o.clientOperationId));
        if (sentIds.length === 1) {
          reached.resolve();
          await gate.promise;
        }
        return plain(503);
      }),
    );

    const run = ob.drain({ ...BASE, scope: ANA, accessToken: "t" });
    await reached.promise;
    const pressed = ob.drain({ ...BASE, scope: ANA, accessToken: "t", retryNow: true });
    gate.resolve();
    await Promise.all([run, pressed]);

    // Pass 1 sent B (A was waiting). The pass Sync now added skips A's wait,
    // but not B's: B already failed in this run.
    expect(sentIds).toEqual([[fresh.clientOperationId], [waiting.clientOperationId]]);
    const attempts = (await ob.snapshot(ANA)).items.map((i) => i.attempts);
    expect(attempts).toEqual([2, 1]);
  });
});
