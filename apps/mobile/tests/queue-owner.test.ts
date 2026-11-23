import { beforeEach, describe, expect, it, vi } from "vitest";
import { OWNER_PAYLOAD, applied, syncServer, testCipher, uuid } from "./helpers/offline";

/**
 * Queued captures belong to whoever queued them.
 *
 * Each account's queue is sealed and stored apart (outbox v2), so one officer's
 * captures are neither shown to nor sent by the next person on a shared phone.
 * The owner stamp is kept for display, and `sendableBy` still governs the
 * separate photograph, tag-link and offline-tag queues.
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

const SERVER = "https://identipet.example";
const ANA_OWNER = { profileId: "ana", baseUrl: SERVER, displayName: "Ana Reyes" };
const LITO_OWNER = { profileId: "lito", baseUrl: SERVER, displayName: "Dr Santos" };

let qo: typeof import("../src/queue-owner");
let ob: typeof import("../src/outbox");
let scope: typeof import("../src/scope");

beforeEach(async () => {
  storage.clear();
  vi.resetModules();
  (await import("../src/vault")).setCipher(testCipher());
  qo = await import("../src/queue-owner");
  ob = await import("../src/outbox");
  scope = await import("../src/scope");
  vi.unstubAllGlobals();
});

const capture = () => ({ entity: "owner_draft", payload: { ...OWNER_PAYLOAD } }) as const;

describe("who a queued capture belongs to", () => {
  it("is stamped with whoever is signed in when it is queued", async () => {
    qo.setQueueOwner(ANA_OWNER);
    scope.setActiveScope(scope.scopeFor("ana", SERVER));
    await ob.enqueue(capture());
    expect((await ob.snapshot()).items[0]?.owner).toEqual(ANA_OWNER);
  });

  it("goes into the queue of the account signed in at the moment of queueing", async () => {
    scope.setActiveScope(scope.scopeFor("ana", SERVER));
    const queued = ob.enqueue(capture());
    scope.setActiveScope(scope.scopeFor("lito", SERVER)); // a switch before the write lands
    await queued;
    expect((await ob.snapshot(scope.scopeFor("ana", SERVER))).items).toHaveLength(1);
    expect((await ob.snapshot(scope.scopeFor("lito", SERVER))).items).toHaveLength(0);
  });

  it("is sent only by its own account", async () => {
    const ana = scope.scopeFor("ana", SERVER);
    const lito = scope.scopeFor("lito", SERVER);
    await ob.save(capture(), { scope: ana });
    await ob.save(capture(), { scope: lito });
    const server = syncServer(() => applied("s", "lito"));
    vi.stubGlobal("fetch", vi.fn(server.fetchMock));
    await ob.drain({ baseUrl: SERVER, role: "veterinary_staff", scope: lito, accessToken: "t" });
    expect(server.calls.flatMap((c) => c.ops)).toHaveLength(1);
    expect((await ob.snapshot(ana)).items[0]?.state).toBe("pending"); // waits for Ana
  });

  it("is not sent to a different server, even by its owner", () => {
    expect(qo.sendableBy(ANA_OWNER, { profileId: "ana", baseUrl: "https://other.example" })).toBe(
      false,
    );
    expect(qo.sendableBy(ANA_OWNER, { profileId: "ana", baseUrl: SERVER })).toBe(true);
    expect(qo.sendableBy(LITO_OWNER, { profileId: "ana", baseUrl: SERVER })).toBe(false);
  });

  it("an item from before owners were recorded is still sendable by whoever is signed in", () => {
    expect(qo.sendableBy(undefined, { profileId: "lito", baseUrl: SERVER })).toBe(true);
  });
});
