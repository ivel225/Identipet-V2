import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The offline outbox.
 *
 * One rule sits underneath all of these: **a capture is never lost.** Field
 * staff record a household at a doorstep with no signal, and the device is the
 * only copy until the server acknowledges it. An item dropped because a request
 * failed is a household that was visited and then forgotten, and nobody finds
 * out until someone goes back.
 *
 * The second rule is that a retry must never create a second record. The
 * clientOperationId is minted once, at capture, and every retry carries it.
 *
 * Both were enforced only by reading the code until these existed.
 */

// ---------------------------------------------------------------------------
// Doubles for the native modules. AsyncStorage is a Map; randomUUID counts up
// so assertions can name the ids they expect.
// ---------------------------------------------------------------------------

const storage = new Map<string, string>();

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));

let uuidCounter = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () => `op-${++uuidCounter}`,
}));

const { drain, enqueue, snapshot, clearCompleted, appliedEntityIds, purge } =
  await import("../src/outbox");

const OWNER = {
  firstName: "Field",
  middleName: "",
  lastName: "Capture",
  contactNumber: "",
  email: "",
  addressLine: "",
  barangayId: "",
} as const;

function ownerCapture() {
  return { entity: "owner_draft", payload: { ...OWNER } } as const;
}

/** Replies the server can give, as the drain would see them. */
function respondWith(outcomes: unknown[], status = 200) {
  return vi.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({ outcomes }),
  })) as unknown as typeof fetch;
}

const OPTIONS = { baseUrl: "http://localhost:3000", role: "field_personnel" as const };

beforeEach(async () => {
  storage.clear();
  uuidCounter = 0;
  await purge();
  vi.restoreAllMocks();
});

describe("capture", () => {
  it("mints one operation id and persists immediately", async () => {
    const id = await enqueue(ownerCapture());

    expect(id).toBe("op-1");
    // Written before any network call. The device is the only copy.
    const snap = await snapshot();
    expect(snap.pending).toBe(1);
    expect(snap.items[0]!.operation.clientOperationId).toBe("op-1");
  });

  it("keeps capture order", async () => {
    await enqueue(ownerCapture());
    await enqueue(ownerCapture());

    const ids = (await snapshot()).items.map((i) => i.operation.clientOperationId);
    expect(ids).toEqual(["op-1", "op-2"]);
  });
});

describe("draining", () => {
  it("sends queued operations in capture order", async () => {
    await enqueue(ownerCapture());
    await enqueue(ownerCapture());

    const fetchMock = respondWith([
      { clientOperationId: "op-1", status: "applied", entityId: "server-1" },
      { clientOperationId: "op-2", status: "applied", entityId: "server-2" },
    ]);
    vi.stubGlobal("fetch", fetchMock);

    const result = await drain(OPTIONS);

    expect(result.applied).toBe(2);
    // An animal queued after its household must be sent after it, because the
    // server resolves the reference in batch order.
    const body = JSON.parse(
      (fetchMock as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body,
    );
    expect(body.operations.map((o: { clientOperationId: string }) => o.clientOperationId)).toEqual([
      "op-1",
      "op-2",
    ]);
  });

  it("records the server id, which is how a photograph finds its animal", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      respondWith([{ clientOperationId: "op-1", status: "applied", entityId: "server-1" }]),
    );

    await drain(OPTIONS);
    expect((await appliedEntityIds()).get("op-1")).toBe("server-1");
  });

  it("treats a replay as settled without creating anything", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      respondWith([{ clientOperationId: "op-1", status: "duplicate", entityId: "server-1" }]),
    );

    const result = await drain(OPTIONS);
    expect(result.duplicate).toBe(1);
    expect((await appliedEntityIds()).get("op-1")).toBe("server-1");
  });
});

describe("nothing is ever dropped", () => {
  it("keeps the item when the network fails", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("no route to host");
      }),
    );

    const result = await drain(OPTIONS);

    expect(result.offline).toBe(true);
    // Still queued. This is the whole point of the file.
    const snap = await snapshot();
    expect(snap.items).toHaveLength(1);
    expect(snap.items[0]!.operation.clientOperationId).toBe("op-1");
  });

  it("keeps the item when the server errors, and backs off", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal("fetch", respondWith([], 503));

    await drain(OPTIONS);

    const [item] = (await snapshot()).items;
    expect(item).toBeDefined();
    expect(item!.attempts).toBeGreaterThan(0);
    // Not retried instantly in a loop against a server that is already
    // struggling.
    expect(item!.nextAttemptAt).toBeGreaterThan(Date.now());
  });

  it("does not resend an item whose backoff has not elapsed", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal("fetch", respondWith([], 503));
    await drain(OPTIONS);

    const second = respondWith([]);
    vi.stubGlobal("fetch", second);
    const result = await drain(OPTIONS);

    expect(result.attempted).toBe(0);
    expect(second).not.toHaveBeenCalled();
  });

  it("reuses the SAME operation id on retry", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("offline");
      }),
    );
    await drain(OPTIONS);

    // Force the backoff to have elapsed.
    const raw = JSON.parse(storage.get("identipet.outbox.v1")!);
    raw[0].nextAttemptAt = 0;
    storage.set("identipet.outbox.v1", JSON.stringify(raw));

    const retry = respondWith([{ clientOperationId: "op-1", status: "duplicate", entityId: "s1" }]);
    vi.stubGlobal("fetch", retry);
    await drain(OPTIONS);

    const body = JSON.parse((retry as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1].body);
    // Regenerating the id here would defeat the server's whole idempotency
    // mechanism and turn one household into two.
    expect(body.operations[0].clientOperationId).toBe("op-1");
  });
});

describe("a rejection is final", () => {
  it("stops retrying something the server will never accept", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      respondWith([{ clientOperationId: "op-1", status: "rejected", reason: "Owner not found." }]),
    );

    const result = await drain(OPTIONS);
    expect(result.rejected).toBe(1);

    const [item] = (await snapshot()).items;
    // Kept and visible, with its reason. Retried forever it would hide why.
    expect(item!.status).toBe("rejected");
    expect(item!.lastError).toContain("Owner not found");
  });
});

describe("tidying the queue", () => {
  it("removes sent items", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      respondWith([{ clientOperationId: "op-1", status: "applied", entityId: "server-1" }]),
    );
    await drain(OPTIONS);

    await clearCompleted(new Set());
    expect((await snapshot()).items).toHaveLength(0);
  });

  it("keeps a sent item something still references", async () => {
    await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      respondWith([{ clientOperationId: "op-1", status: "applied", entityId: "server-1" }]),
    );
    await drain(OPTIONS);

    // A queued photograph reads its animal's server id back out of this queue.
    // Clearing the row first would orphan the picture.
    await clearCompleted(new Set(["op-1"]));

    expect((await snapshot()).items).toHaveLength(1);
    expect((await appliedEntityIds()).get("op-1")).toBe("server-1");
  });
});
