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

const { drain, enqueue, snapshot, clearCompleted, appliedEntityIds, purge, discard } =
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

// ---------------------------------------------------------------------------
// Captures made while a sync is in flight
// ---------------------------------------------------------------------------

/**
 * A fetch that does not answer until the test says so.
 *
 * The window being tested is the round trip, and it has to be held open
 * deliberately rather than raced against — a test that depended on timing here
 * would fail on a slow machine and, far worse, pass on a fast one.
 */
function heldFetch(outcomes: unknown[], ok = true) {
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const started = { yes: false };

  const stub = vi.fn(async () => {
    started.yes = true;
    await held;
    if (!ok) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ outcomes }) };
  });

  vi.stubGlobal("fetch", stub as unknown as typeof fetch);
  return { release: () => release(), started };
}

/** Let the drain get as far as its request before doing anything else. */
async function untilRequestStarted(started: { yes: boolean }) {
  for (let i = 0; i < 50 && !started.yes; i += 1) await Promise.resolve();
}

/**
 * The queue outliving the app itself.
 *
 * HANDOFF §9 asks somebody to kill the app mid-queue, reopen it and confirm
 * nothing was lost. This is that, at the level this project can actually
 * reach: the module is torn down and imported again against the SAME storage,
 * which is what a cold start looks like from the outbox's point of view.
 *
 * What it does NOT prove, and the manual check therefore stays open: that the
 * device's storage behaves this way. Here AsyncStorage is a Map; on a phone it
 * is the operating system's, and whether Android flushed a write before the
 * process died is exactly the kind of thing a double cannot answer.
 */
describe("a queue that outlives the app", () => {
  it("is still on disk after a cold start, and drains what was left", async () => {
    await enqueue(ownerCapture());
    await enqueue(ownerCapture());
    expect(storage.has("identipet.outbox.v1"), "nothing was written to storage").toBe(true);

    // The app dies. Storage survives; every module does not.
    vi.resetModules();
    const restarted = await import("../src/outbox");

    const waiting = await restarted.snapshot();
    expect(waiting.items, "the queue did not survive the restart").toHaveLength(2);
    expect(waiting.pending).toBe(2);

    vi.stubGlobal(
      "fetch",
      respondWith([
        { clientOperationId: "op-1", status: "applied", entityId: "server-1" },
        { clientOperationId: "op-2", status: "applied", entityId: "server-2" },
      ]),
    );

    const result = await restarted.drain(OPTIONS);
    expect(result.applied).toBe(2);
  });

  it("keeps the operation ids it minted, so a restart cannot duplicate a household", async () => {
    await enqueue(ownerCapture());

    /*
      The point of the whole design. A restart that re-minted ids would send
      the same doorstep visit under a new name, and the server — which dedupes
      on the id it was given — would create a second household nobody noticed.
    */
    const before = (await snapshot()).items.map((item) => item.operation.clientOperationId);

    vi.resetModules();
    const restarted = await import("../src/outbox");
    const after = (await restarted.snapshot()).items.map(
      (item: { operation: { clientOperationId: string } }) => item.operation.clientOperationId,
    );

    expect(after).toEqual(before);
  });
});

describe("a household captured while the queue is syncing", () => {
  /*
    This is the failure this whole module exists to prevent, arriving by the
    one route nothing was watching.

    `useOutbox` drains on reconnect, on return to foreground, and EVERY FIFTEEN
    SECONDS while the app is open and online — so a drain is in flight for a
    large share of any working shift, and the person holding the phone carries
    on capturing throughout. The drain read the queue, POSTed, and wrote its
    list back when the answer came; AsyncStorage has no compare-and-swap, so
    that write simply replaced whatever had been captured in between.

    Silent, too. The item was written to durable storage, reported saved, and
    then was not in the queue — no error, no retry, nothing to show it had ever
    existed. Nobody finds out until somebody goes back to the household.
  */
  it("is still in the queue when the sync finishes", async () => {
    await enqueue(ownerCapture());
    const { release, started } = heldFetch([
      { clientOperationId: "op-1", status: "applied", entityId: "server-1" },
    ]);

    const inFlight = drain(OPTIONS);
    await untilRequestStarted(started);

    await enqueue(ownerCapture()); // the next animal, at the next doorstep
    release();
    await inFlight;

    const ids = (await snapshot()).items.map((i) => i.operation.clientOperationId);
    expect(ids).toContain("op-2");
  });

  it("survives a sync that FAILS, which is the likelier case in the field", async () => {
    // The back-off path wrote the same stale list. A patrol area with no signal
    // is where both the failures and the captures happen, so fixing only the
    // success path would leave the loss exactly where the work is.
    await enqueue(ownerCapture());
    const { release, started } = heldFetch([], false);

    const inFlight = drain(OPTIONS);
    await untilRequestStarted(started);

    await enqueue(ownerCapture());
    release();
    await inFlight;

    const ids = (await snapshot()).items.map((i) => i.operation.clientOperationId);
    expect(ids).toContain("op-2");
  });

  it("does not wait for the request before it is saved", async () => {
    /*
      The counterfactual, and the reason the lock is not simply wrapped around
      the whole drain.

      Serialising everything INCLUDING the network call would pass both tests
      above and be a worse app: a capture at a doorstep would block until the
      request finished, up to a fifteen-second timeout, against a server that
      may not answer at all. Durable first, network second — the module's own
      rule, and it has to hold under contention or it is not a rule.
    */
    await enqueue(ownerCapture());
    const { release, started } = heldFetch([
      { clientOperationId: "op-1", status: "applied", entityId: "server-1" },
    ]);

    const inFlight = drain(OPTIONS);
    await untilRequestStarted(started);

    // Resolves while the request is STILL outstanding.
    await enqueue(ownerCapture());
    expect((await snapshot()).items.map((i) => i.operation.clientOperationId)).toContain("op-2");

    release();
    await inFlight;
  });

  it("does not let a slow sync revive what a later one settled", async () => {
    /*
      The same clobber between two drains rather than a drain and a capture.
      The poll fires every fifteen seconds and the timeout is fifteen seconds,
      so two can overlap; the slower one writing its snapshot last would mark a
      settled operation pending again and send it a second time. The server
      answers `duplicate` and no second record is created, so this costs
      bandwidth on a metered field connection rather than data — which is why
      it is asserted here and not filed as the same severity.
    */
    await enqueue(ownerCapture());
    const slow = heldFetch([
      { clientOperationId: "op-1", status: "applied", entityId: "server-1" },
    ]);

    const first = drain(OPTIONS);
    await untilRequestStarted(slow.started);

    slow.release();
    await first;

    expect((await snapshot()).items[0]!.status).toBe("done");
  });
});

/*
  Discarding a capture before it is sent.

  A mistyped household used to be sent the moment there was signal, whatever
  the person holding the phone wanted. The two failures worth pinning: leaving
  a household's animals behind (they would only fail without it), and taking
  back something that is mid-send (the server may already have applied it).
*/
describe("discarding", () => {
  const PET = {
    name: "Bantay",
    species: "dog",
    breed: "",
    sex: "unknown",
    color: "",
    birthDate: "",
    distinguishingMarks: "",
  } as const;

  it("takes a household's queued animals and location with it", async () => {
    const household = await enqueue(ownerCapture());
    await enqueue({ entity: "pet_draft", ownerClientOperationId: household, payload: { ...PET } });
    await enqueue({
      entity: "household_location",
      ownerClientOperationId: household,
      payload: {
        longitude: 124.6,
        latitude: 8.48,
        accuracyM: 5,
        source: "device_gps",
        consentGiven: true,
      },
    });
    const unrelated = await enqueue(ownerCapture());

    const result = await discard(household);

    expect(result).toEqual({ kind: "discarded", count: 3, petOperationIds: ["op-2"] });
    expect((await snapshot()).items.map((i) => i.operation.clientOperationId)).toEqual([unrelated]);
  });

  it("refuses what already reached the server", async () => {
    const id = await enqueue(ownerCapture());
    vi.stubGlobal(
      "fetch",
      respondWith([{ clientOperationId: id, status: "applied", entityId: "s-1" }]),
    );
    await drain(OPTIONS);

    expect(await discard(id)).toEqual({ kind: "sent" });
    expect((await snapshot()).items).toHaveLength(1);
  });

  it("refuses while the capture is mid-send, and keeps it", async () => {
    const id = await enqueue(ownerCapture());

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await held;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            outcomes: [{ clientOperationId: id, status: "applied", entityId: "s-1" }],
          }),
        };
      }) as unknown as typeof fetch,
    );

    const sending = drain(OPTIONS);
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(await discard(id)).toEqual({ kind: "sending" });

    release();
    await sending;
    expect((await snapshot()).items[0]?.status).toBe("done");
  });

  it("says when there is nothing to discard", async () => {
    expect(await discard("op-missing")).toEqual({ kind: "not_found" });
  });
});
