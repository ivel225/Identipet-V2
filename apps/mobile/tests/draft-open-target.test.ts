import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_PAYLOAD, petPayload, testCipher, uuid } from "./helpers/offline";

/**
 * A record saved on this phone can be opened before the phone has synced.
 *
 * Until its receipt arrives a draft has no server id, so the only handle a list
 * has on it is its local id. `draftOpenTarget` is the one place that decides
 * what a row opens, so no list can fall back to `undefined` and go dead.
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

beforeEach(async () => {
  storage.clear();
  uuidCounter = 0;
  vi.resetModules();
  const vault = await import("../src/vault");
  vault.setCipher(testCipher());
  vi.unstubAllGlobals();
});

describe("a waiting draft opens by its local id", () => {
  it("an owner saved offline opens from its local id, with no server id", async () => {
    const ob = await import("../src/outbox");
    const ld = await import("../src/local-records");
    const localId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD },
    } as never);
    const snap = await ob.snapshot();
    const [draft] = ld.ownerDrafts(snap.items);

    expect(draft.entityId).toBeNull();
    expect(ld.draftOpenTarget(draft)).toEqual({ kind: "draft", localId });
  });

  it("a pet saved offline opens from its local id, with no server id", async () => {
    const ob = await import("../src/outbox");
    const ld = await import("../src/local-records");
    const localId = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: uuid(900),
      payload: { ...petPayload("Bantay") },
    } as never);
    const snap = await ob.snapshot();
    const [draft] = ld.petDrafts(snap.items);

    expect(draft.entityId).toBeNull();
    expect(ld.draftOpenTarget(draft)).toEqual({ kind: "draft", localId });
  });

  it("an open draft screen switches to the server id once the capture syncs", async () => {
    const ob = await import("../src/outbox");
    const ld = await import("../src/local-records");
    const ownerLocal = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD },
    } as never);
    const petLocal = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocal,
      payload: { ...petPayload("Bantay") },
    } as never);
    const waiting = (await ob.snapshot()).items;
    const stack = [
      { kind: "owner" as const, id: ownerLocal },
      { kind: "pet" as const, id: petLocal },
    ];

    // Still waiting: nothing moves, and the same stack comes back so no re-render loops.
    expect(ld.retargetOpenRecords(stack, waiting)).toBe(stack);

    const synced = waiting.map((item) => ({
      ...item,
      state: "synced" as const,
      entityId: item.operation.clientOperationId === ownerLocal ? "owner-srv" : "pet-srv",
    }));
    expect(ld.retargetOpenRecords(stack, synced)).toEqual([
      { kind: "owner", id: "owner-srv" },
      { kind: "pet", id: "pet-srv" },
    ]);
    // The server id still finds the draft, so the screen keeps its data until the server copy loads.
    expect(ld.findOwnerDraft(synced, "owner-srv")?.localId).toBe(ownerLocal);
  });

  it("says which edited fields could not follow a send that finished while saving", async () => {
    const ld = await import("../src/local-records");
    expect(
      ld.describeEditResult({
        kind: "updated_in_place",
        clientOperationId: "x",
        localSavedAt: null,
      }),
    ).toBe("Updated on this phone. One record will sync with the latest values.");
    expect(
      ld.describeEditResult({
        kind: "queued_record_change",
        entityId: "srv",
        changeOperationId: "c",
        locationOperationId: null,
        unheldChanged: [],
      }),
    ).toBe("The send completed while saving, so your changes were queued for the synced record.");
    expect(
      ld.describeEditResult({
        kind: "queued_record_change",
        entityId: "srv",
        changeOperationId: null,
        locationOperationId: null,
        unheldChanged: ["contactNumber", "addressLine"],
      }),
    ).toBe(
      "The send completed while saving, so your changes were queued for the synced record. Not changed: contact number, street address. Change them on the record once there is a connection.",
    );
  });

  it("a draft that has synced opens by its server id", async () => {
    const ld = await import("../src/local-records");
    const target = ld.draftOpenTarget({
      localId: "op-1",
      entityId: "server-42",
    } as never);
    expect(target).toEqual({ kind: "registered", id: "server-42" });
  });
});
