import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher, uuid } from "./helpers/offline";

/**
 * The whole register on the phone: saved automatically, removed only on a
 * complete answer, and tags identified offline by digest alone.
 */

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
let n = 0;
vi.mock("expo-crypto", () => ({ randomUUID: () => uuid(++n) }));

const api = vi.hoisted(() => ({ fetchOfflineRegister: vi.fn() }));
vi.mock("../src/api", () => api);

const ANA = { profileId: "ana", deployment: "https://identipet.example" };
const IDENTITY = { baseUrl: ANA.deployment, role: "field_personnel" as const, accessToken: "t" };
const DIGEST = (c: string) => c.repeat(64);

let reg: typeof import("../src/offline-register");
let cache: typeof import("../src/record-cache");
let scope: typeof import("../src/scope");

beforeEach(async () => {
  storage.clear();
  vi.resetModules();
  api.fetchOfflineRegister.mockReset();
  (await import("../src/vault")).setCipher(testCipher());
  scope = await import("../src/scope");
  cache = await import("../src/record-cache");
  reg = await import("../src/offline-register");
  reg.resetRefreshForTests();
  await scope.noteAuthorized(ANA);
});

function owner(i: number, barangayId = "b-carmen") {
  return {
    id: `o${i}`,
    name: `Owner ${i}`,
    firstName: "Owner",
    middleName: null,
    lastName: `${i}`,
    registrationStatus: "verified" as const,
    barangayId,
    barangayName: "Carmen",
    version: 1,
  };
}

function pet(i: number, ownerId: string) {
  return {
    id: `p${i}`,
    name: `Pet ${i}`,
    species: "dog" as const,
    sex: "male" as const,
    breed: "Aspin",
    color: "brown",
    markings: null,
    age: "1 year",
    ownerName: `Owner ${i}`,
    registrationStatus: "verified" as const,
    vaccination: "current" as const,
    ownerId,
    version: 2,
  };
}

function snapshot(overrides: Partial<import("../src/offline-register").OfflineRegister> = {}) {
  return {
    generatedAt: new Date().toISOString(),
    complete: true,
    owners: [owner(1), owner(2, "b-bulua")],
    pets: [pet(1, "o1"), pet(2, "o2")],
    tags: [
      {
        tokenDigest: DIGEST("a"),
        label: "CDO-000001",
        status: "active",
        petId: "p1",
        inStorage: false,
      },
      {
        tokenDigest: DIGEST("b"),
        label: "CDO-000017",
        status: "active",
        petId: null,
        inStorage: true,
      },
      {
        tokenDigest: DIGEST("c"),
        label: "CDO-000009",
        status: "replaced",
        petId: "p2",
        inStorage: false,
      },
      {
        tokenDigest: DIGEST("d"),
        label: "CDO-000030",
        status: "active",
        petId: null,
        inStorage: false,
      },
    ],
    barangays: [{ id: "b-carmen", code: "CAR", name: "Carmen" }],
    ...overrides,
  } as import("../src/offline-register").OfflineRegister;
}

describe("saving the register", () => {
  it("saves every household and animal across barangays, linked, with no contact details", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    const owners = (await cache.savedRecords(ANA, "owner")).records;
    const pets = (await cache.savedRecords(ANA, "pet")).records;
    expect(owners.map((o) => o.id).sort()).toEqual(["o1", "o2"]);
    expect(owners.find((o) => o.id === "o1")?.petIds).toEqual(["p1"]);
    expect(pets.find((p) => p.id === "p2")).toMatchObject({
      ownerId: "o2",
      packBarangayId: "b-bulua",
    });
  });

  it("refuses a snapshot carrying contact details or addresses", () => {
    const leaky = snapshot();
    const withContact = {
      ...leaky,
      owners: [{ ...leaky.owners[0], contactNumber: "0917 000 0000", address: "Purok 1" }],
    };
    expect(reg.offlineRegisterSchema.safeParse(leaky).success).toBe(true);
    expect(reg.offlineRegisterSchema.safeParse(withContact).success).toBe(false);
  });

  it("a complete snapshot removes records it no longer contains, including opened ones", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    await cache.rememberRecord(ANA, "pet", pet(9, "o1"), { generation: scope.currentGeneration() });
    await reg.applySnapshot(
      ANA,
      snapshot({ owners: [owner(1)], pets: [pet(1, "o1")] }),
      scope.currentGeneration(),
    );
    expect((await cache.savedRecords(ANA, "owner")).records.map((o) => o.id)).toEqual(["o1"]);
    expect((await cache.savedRecords(ANA, "pet")).records.map((p) => p.id)).toEqual(["p1"]);
  });

  it("an incomplete snapshot removes nothing and keeps the earlier tag list", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    await reg.applySnapshot(
      ANA,
      snapshot({ complete: false, owners: [], pets: [], tags: [] }),
      scope.currentGeneration(),
    );
    expect((await cache.savedRecords(ANA, "owner")).records).toHaveLength(2);
    expect((await reg.identifyOffline(ANA, DIGEST("a")))?.resolution.result).toBe("known");
    expect((await reg.registerStatus(ANA))?.complete).toBe(false);
  });

  it("writes nothing once the person who asked has signed out", async () => {
    const generation = scope.currentGeneration();
    scope.advanceGeneration();
    expect(await reg.applySnapshot(ANA, snapshot(), generation)).toBeNull();
    expect((await cache.savedRecords(ANA, "owner")).records).toEqual([]);
  });

  it("keeps 30,000 households, 50,000 pets and 50,000 tags, with no stored value over ~2 MB", async () => {
    const bigOwners = Array.from({ length: 30_000 }, (_, i) => ({
      ...owner(i),
      name: "Maria Concepcion Dela Cruz-Santos",
    }));
    const bigPets = Array.from({ length: 50_000 }, (_, i) => ({
      ...pet(i, `o${i % 30_000}`),
      breed: "Labrador Retriever mix",
      markings: "white patch on chest, black left ear",
    }));
    const bigTags = bigPets.map((p, i) => ({
      tokenDigest: i.toString(16).padStart(64, "0"),
      label: `CDO-${String(i).padStart(6, "0")}`,
      status: "active" as const,
      petId: p.id,
      inStorage: false,
    }));
    const status = await reg.applySnapshot(
      ANA,
      snapshot({ owners: bigOwners, pets: bigPets, tags: bigTags }),
      scope.currentGeneration(),
    );
    expect(status).toMatchObject({ complete: true, owners: 30_000, pets: 50_000 });
    expect((await cache.savedRecords(ANA, "owner")).records).toHaveLength(30_000);
    expect((await cache.savedRecords(ANA, "pet")).records).toHaveLength(50_000);
    expect(
      (await reg.identifyOffline(ANA, bigTags[49_999]!.tokenDigest))?.resolution,
    ).toMatchObject({
      result: "known",
      pet: { petId: "p49999" },
    });
    // Android reads one stored value through a ~2 MB window. The real cipher
    // (AES-GCM, base64) is a third larger than the JSON the test cipher stores.
    const largest = Math.max(...[...storage.values()].map((v) => v.length));
    expect(Math.ceil((largest * 4) / 3)).toBeLessThan(2_000_000);
  }, 60_000);

  it("replaces the register in one switch and leaves no old pieces behind", async () => {
    const many = Array.from({ length: 4_000 }, (_, i) => pet(i, "o1"));
    await reg.applySnapshot(ANA, snapshot({ pets: many }), scope.currentGeneration());
    const keysAfterBig = storage.size;
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    expect((await cache.savedRecords(ANA, "pet")).records.map((p) => p.id).sort()).toEqual([
      "p1",
      "p2",
    ]);
    expect(storage.size).toBeLessThan(keysAfterBig);
    // Repeating the same write does not grow storage.
    const keys = storage.size;
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    expect(storage.size).toBe(keys);
  });

  it("forgets one record from the register when it is archived or refused", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    await cache.forgetRecord(ANA, "pet", "p2");
    expect((await cache.savedRecords(ANA, "pet")).records.map((p) => p.id)).toEqual(["p1"]);
  });

  it("is wiped with every other read copy on sign-out", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    await cache.wipeReadCopies(ANA);
    (await import("../src/register-store")).resetRegisterMemoForTests();
    expect((await cache.savedRecords(ANA, "owner")).records).toEqual([]);
    expect(await reg.identifyOffline(ANA, DIGEST("a"))).toBeNull();
  });
});

describe("identifying a tag offline", () => {
  beforeEach(async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
  });

  it("names the animal on a live tag, without owner contact details", async () => {
    const found = await reg.identifyOffline(ANA, DIGEST("a"));
    expect(found?.resolution).toMatchObject({
      result: "known",
      pet: { petId: "p1", name: "Pet 1", owner: null },
    });
  });

  it("says a stock tag is in storage", async () => {
    expect((await reg.identifyOffline(ANA, DIGEST("b")))?.resolution).toMatchObject({
      result: "unassigned",
      label: "CDO-000017",
    });
  });

  it("says a replaced tag is inactive", async () => {
    expect((await reg.identifyOffline(ANA, DIGEST("c")))?.resolution.result).toBe("inactive");
  });

  it("does not reveal an animal this account cannot see", async () => {
    expect((await reg.identifyOffline(ANA, DIGEST("d")))?.resolution.result).toBe("unauthorized");
  });

  it("reports a tag missing from the list as not on this phone", async () => {
    expect((await reg.identifyOffline(ANA, DIGEST("e")))?.resolution.result).toBe("unknown");
  });

  it("says nothing when the saved list is past the offline window", async () => {
    expect(
      await reg.identifyOffline(ANA, DIGEST("a"), Date.now() + cache.MAX_AGE_MS + 1),
    ).toBeNull();
  });

  it("never stores a tag code, only digests", () => {
    const sealed = [...storage.values()].join("");
    expect(sealed).not.toContain("identipet:v1:");
  });
});

describe("refreshing automatically", () => {
  it("refreshes on the first sync, then on the interval or when forced, never back to back", async () => {
    api.fetchOfflineRegister.mockResolvedValue({ kind: "ok", data: snapshot() });
    let clock = Date.now();
    const now = () => clock;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("refreshed");
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("skipped");
    // Forced (records synced / back online), but not within the minimum gap.
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now, force: true })).kind).toBe(
      "skipped",
    );
    clock += reg.MIN_FORCED_GAP_MS;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now, force: true })).kind).toBe(
      "refreshed",
    );
    clock += reg.REFRESH_INTERVAL_MS;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("refreshed");
    expect(api.fetchOfflineRegister).toHaveBeenCalledTimes(3);
  });

  it("refreshes less often as the register grows", () => {
    expect(reg.refreshIntervalMs(16)).toBe(15 * 60_000);
    expect(reg.refreshIntervalMs(2_000)).toBe(30 * 60_000);
    expect(reg.refreshIntervalMs(80_000)).toBe(60 * 60_000);
  });

  it("backs off after repeated failures, up to 15 minutes", async () => {
    expect([1, 2, 3, 4, 5, 9].map(reg.retryDelayAfterFailure)).toEqual(
      [1, 2, 4, 8, 15, 15].map((m) => m * 60_000),
    );
    api.fetchOfflineRegister.mockResolvedValue({ kind: "offline", message: "No signal" });
    let clock = Date.now();
    const now = () => clock;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("failed");
    clock += 30_000;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now, force: true })).kind).toBe(
      "skipped",
    );
    clock += 60_000;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("failed");
    clock += 60_000; // second failure waits 2 minutes, not 1
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("skipped");
  });

  it("brings in records registered offline once they have synced", async () => {
    let clock = Date.now();
    const now = () => clock;
    api.fetchOfflineRegister.mockResolvedValueOnce({ kind: "ok", data: snapshot() });
    await reg.refreshOfflineRegister(ANA, IDENTITY, { now });
    api.fetchOfflineRegister.mockResolvedValueOnce({
      kind: "ok",
      data: snapshot({
        owners: [owner(1), owner(2), owner(3)],
        pets: [pet(1, "o1"), pet(3, "o3")],
      }),
    });
    clock += reg.MIN_FORCED_GAP_MS;
    await reg.refreshOfflineRegister(ANA, IDENTITY, { now, force: true });
    expect((await cache.savedRecords(ANA, "pet")).records.map((p) => p.id).sort()).toEqual([
      "p1",
      "p3",
    ]);
  });

  it("keeps the saved copy when the office is unreachable or sends something unreadable", async () => {
    let clock = Date.now();
    const now = () => clock;
    api.fetchOfflineRegister.mockResolvedValueOnce({ kind: "ok", data: snapshot() });
    await reg.refreshOfflineRegister(ANA, IDENTITY, { now });
    api.fetchOfflineRegister.mockResolvedValueOnce({ kind: "offline", message: "No signal" });
    clock += reg.MIN_FORCED_GAP_MS;
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now, force: true })).kind).toBe(
      "failed",
    );
    reg.resetRefreshForTests();
    api.fetchOfflineRegister.mockResolvedValueOnce({ kind: "ok", data: { owners: "everything" } });
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY, { now })).kind).toBe("failed");
    expect((await cache.savedRecords(ANA, "owner")).records).toHaveLength(2);
  });
});

describe("reading a large register in parts", () => {
  const part = (n: number, parts: number, extra: Record<string, unknown> = {}) => ({
    kind: "ok" as const,
    data: {
      generatedAt: new Date().toISOString(),
      complete: true,
      part: n,
      parts,
      owners: [owner(n)],
      pets: [pet(n, `o${n}`)],
      tags: [],
      barangays: n === 1 ? [{ id: "b-carmen", code: "CAR", name: "Carmen" }] : [],
      ...extra,
    },
  });

  it("joins every part into one register", async () => {
    api.fetchOfflineRegister.mockImplementation(async (_: unknown, n: number) => part(n, 3));
    const result = await reg.refreshOfflineRegister(ANA, IDENTITY);
    expect(result).toMatchObject({
      kind: "refreshed",
      status: { owners: 3, pets: 3, complete: true },
    });
    expect(api.fetchOfflineRegister.mock.calls.map((c) => c[1])).toEqual([1, 2, 3]);
    expect((await cache.savedRecords(ANA, "pet")).records.map((p) => p.id).sort()).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
  });

  it("saves nothing new when any part fails, and keeps the earlier copy", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    api.fetchOfflineRegister.mockImplementation(async (_: unknown, n: number) =>
      n === 2 ? { kind: "offline", message: "No signal" } : part(n, 3),
    );
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY)).kind).toBe("failed");
    expect((await cache.savedRecords(ANA, "pet")).records.map((p) => p.id).sort()).toEqual([
      "p1",
      "p2",
    ]);
  });

  it("treats the joined copy as incomplete if any part says so, removing nothing", async () => {
    await reg.applySnapshot(ANA, snapshot(), scope.currentGeneration());
    api.fetchOfflineRegister.mockImplementation(async (_: unknown, n: number) =>
      part(n, 2, n === 2 ? { complete: false } : {}),
    );
    const result = await reg.refreshOfflineRegister(ANA, IDENTITY);
    expect(result).toMatchObject({ kind: "refreshed", status: { complete: false } });
    // Old p2 kept (incomplete read removes nothing); new p1/p2 merged in.
    expect((await cache.savedRecords(ANA, "pet")).records).toHaveLength(2);
  });

  it("gives up if the register changes shape mid-read, or claims too many parts", async () => {
    api.fetchOfflineRegister.mockImplementation(async (_: unknown, n: number) =>
      part(n, n === 1 ? 3 : 4),
    );
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY)).kind).toBe("failed");
    reg.resetRefreshForTests();
    api.fetchOfflineRegister.mockImplementation(async (_: unknown, n: number) =>
      part(n, reg.MAX_PARTS + 1),
    );
    expect((await reg.refreshOfflineRegister(ANA, IDENTITY)).kind).toBe("failed");
  });
});
