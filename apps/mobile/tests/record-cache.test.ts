import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher, uuid } from "./helpers/offline";

/**
 * Saved copies for offline browsing: what is kept, for whom, for how long.
 */

const storage = new Map<string, string>();
const secure = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (k: string) => secure.get(k) ?? null,
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  deleteItemAsync: async (k: string) => void secure.delete(k),
}));
let n = 0;
vi.mock("expo-crypto", () => ({ randomUUID: () => uuid(++n) }));

const ANA = { profileId: "ana", deployment: "https://identipet.example" };
const LITO = { profileId: "lito", deployment: "https://identipet.example" };
const ANA_ELSEWHERE = { profileId: "ana", deployment: "https://test.identipet.example" };
const DAY = 24 * 60 * 60 * 1000;

type Cache = typeof import("../src/record-cache");
type Scope = typeof import("../src/scope");
let cache: Cache;
let scope: Scope;
let cipher = testCipher();

async function load() {
  vi.resetModules();
  (await import("../src/vault")).setCipher(cipher);
  scope = await import("../src/scope");
  cache = await import("../src/record-cache");
}

const guard = () => ({ generation: scope.currentGeneration() });

const ownerDetail = {
  id: "o1",
  name: "Maria Peñaranda",
  address: "Purok 3, Carmen",
  registrationStatus: "verified",
  hasHouseholdLocation: true,
  missing: [],
  contactNumber: "09171234567",
  email: "maria@example.org",
  barangayName: "Carmen",
  firstName: "Maria",
  middleName: null,
  lastName: "Peñaranda",
  addressLine: "Purok 3",
  barangayId: "b-carmen",
  version: 4,
  archivedAt: null,
  archiveReason: null,
  pets: [
    {
      id: "p1",
      name: "Bantay",
      species: "dog",
      breed: "Aspin",
      color: "brown",
      markings: "white chest",
      age: "3 years",
      ownerName: "Maria Peñaranda",
      registrationStatus: "verified",
      vaccination: "due_soon",
      missing: [],
    },
  ],
} as const;

beforeEach(async () => {
  storage.clear();
  secure.clear();
  cipher = testCipher();
  await load();
  await scope.noteAuthorized(ANA);
  await scope.noteAuthorized(LITO);
});

describe("the allowlist", () => {
  it("keeps names, barangay and the owner–pet link, and drops contact details and address", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    const owner = await cache.recallRecord(ANA, "owner", "o1");
    const pet = await cache.recallRecord(ANA, "pet", "p1");
    expect(owner).toMatchObject({
      displayName: "Maria Peñaranda",
      barangayName: "Carmen",
      petIds: ["p1"],
    });
    expect(pet).toMatchObject({ name: "Bantay", ownerId: "o1", vaccination: "due_soon" });
    const everything = JSON.stringify([owner, pet]);
    for (const banned of ["09171234567", "maria@example.org", "Purok 3"]) {
      expect(everything).not.toContain(banned);
    }
    expect(Object.keys(owner!).sort()).toEqual(
      [
        "barangayId",
        "barangayName",
        "cachedAt",
        "displayName",
        "firstName",
        "id",
        "kind",
        "lastName",
        "middleName",
        "origin",
        "packBarangayId",
        "petIds",
        "registrationStatus",
        "version",
      ].sort(),
    );
  });

  it("follows the relationship both ways from the saved copies", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    const owner = (await cache.recallRecord(ANA, "owner", "o1"))!;
    const pets = (await cache.savedRecords(ANA, "pet")).records;
    const detail = cache.ownerDetailFromCache(owner, cache.petsOfOwner(owner, pets));
    expect(detail.pets.map((p) => p.id)).toEqual(["p1"]);
    expect(detail.contactNumber).toBeNull();
    expect(cache.petDetailFromCache(pets[0]!).ownerId).toBe("o1");
  });

  it("evicts an archived record instead of saving it", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    await cache.rememberRecord(
      ANA,
      "owner",
      { ...ownerDetail, archivedAt: "2026-11-20T00:00:00Z" },
      guard(),
    );
    expect(await cache.recallRecord(ANA, "owner", "o1")).toBeNull();
  });

  it("is stored sealed: the name is not in app storage in the clear", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    expect([...storage.values()].join("\n")).not.toContain("Peñaranda");
  });
});

describe("the old cache", () => {
  it("is purged, phone numbers and all, before the new one is read", async () => {
    storage.set(
      "identipet.records.v1",
      JSON.stringify({ "owner:o1": { savedAt: Date.now(), sealed: "x" } }),
    );
    secure.set("identipet.records.key.v1", "deadbeef");
    await load();
    await cache.savedRecords(ANA, "owner");
    expect(storage.has("identipet.records.v1")).toBe(false);
    expect(secure.has("identipet.records.key.v1")).toBe(false);
  });
});

describe("whose copies", () => {
  it("another account on the same phone sees none of them", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    expect((await cache.savedRecords(LITO, "owner")).records).toEqual([]);
  });

  it("signing in elsewhere or as somebody else wipes read copies but keeps unsent work", async () => {
    const { vaultWrite, vaultRead } = await import("../src/vault");
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    await vaultWrite(ANA, "outbox.v2", [{ unsent: true }]);
    await cache.wipeOtherScopesReadCopies(ANA_ELSEWHERE);
    expect((await cache.savedRecords(ANA, "owner")).records).toEqual([]);
    expect((await vaultRead(ANA, "outbox.v2")).kind).toBe("ok");
  });

  it("a restart by the same person keeps them", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    await load();
    await cache.wipeOtherScopesReadCopies(ANA);
    expect(await cache.recallRecord(ANA, "owner", "o1")).not.toBeNull();
  });

  it("a write started under an earlier session is dropped", async () => {
    const stale = guard();
    scope.advanceGeneration(); // somebody signed out meanwhile
    await cache.rememberRecord(ANA, "owner", ownerDetail, stale);
    expect(await cache.recallRecord(ANA, "owner", "o1")).toBeNull();
  });
});

describe("for how long", () => {
  it("a copy older than seven days is not offered", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-01T00:00:00Z"));
      await scope.forgetAuthorized(ANA);
      await scope.noteAuthorized(ANA);
      await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
      vi.setSystemTime(new Date("2026-11-07T23:00:00Z"));
      await scope.noteAuthorized(ANA); // still authorized; only the copy ages
      expect(await cache.recallRecord(ANA, "owner", "o1")).not.toBeNull();
      vi.setSystemTime(new Date("2026-11-08T00:00:01Z"));
      expect(await cache.recallRecord(ANA, "owner", "o1")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("nothing is offered past seven days from the last online authorization check", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-10T08:00:00Z"));
      await scope.forgetAuthorized(ANA);
      await scope.noteAuthorized(ANA);
      await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
      // Re-saved later while the authorization stays old.
      vi.setSystemTime(new Date("2026-11-17T07:59:59Z"));
      await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
      expect((await cache.savedRecords(ANA, "owner")).access.allowed).toBe(true);
      vi.setSystemTime(new Date("2026-11-17T08:00:00Z"));
      const read = await cache.savedRecords(ANA, "owner");
      expect(read.access).toMatchObject({ allowed: false, reason: "window_expired" });
      expect(read.records).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps only the 30 most recently opened copies here; the register lives in its own store", () => {
    const now = 100 * DAY;
    const recent = Array.from({ length: 40 }, (_, i) =>
      cache.projectPet({ ...ownerDetail.pets[0], id: `r${i}` } as never, now - i * 1000, "recent"),
    );
    // Left behind by an older app version's field-visit download.
    const pack = Array.from({ length: 50 }, (_, i) =>
      cache.projectOwner({ ...ownerDetail, id: `k${i}` } as never, now - 5000, "pack", "b-carmen"),
    );
    const kept = cache.prune([...recent, ...pack], now);
    expect(kept).toHaveLength(cache.MAX_RECENT);
    expect(kept.every((r) => r.origin === "recent")).toBe(true);
    expect(cache.MAX_RECENT).toBe(30);
  });
});

describe("reading saved copies", () => {
  it("queues nothing", async () => {
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    const before = [...storage.keys()].filter((k) => k.includes("outbox")).length;
    await cache.savedRecords(ANA, "owner");
    await cache.savedRecords(ANA, "pet");
    await cache.recallRecord(ANA, "owner", "o1");
    expect([...storage.keys()].filter((k) => k.includes("outbox")).length).toBe(before);
  });
});

describe("text either side of the cipher", () => {
  it.each(["Maria Santos", "Peñaranda", "Ma. Luz Dela Cruz – Carmen", "🐕 Bantay"])(
    "round-trips %s",
    (text) => {
      expect(cache.utf8Decode(cache.utf8Encode(text))).toBe(text);
    },
  );

  it("decodes base64 to the same bytes Node does", () => {
    const sample = Buffer.from([0, 1, 127, 128, 254, 255, 0xc3, 0xb1]);
    expect([...cache.base64Bytes(sample.toString("base64"))]).toEqual([...sample]);
  });
});

describe("the device's shared queues", () => {
  it("survive a sign-out wipe of every account's read copies", async () => {
    const { sealedList } = await import("../src/sealed-list");
    const photos = sealedList<{ id: string }>("photoqueue.v2", "identipet.photoqueue.v1");
    await photos.write([{ id: "ph-1" }]);
    await cache.rememberRecord(ANA, "owner", ownerDetail, guard());
    await cache.wipeOtherScopesReadCopies(null);
    expect(await photos.read()).toEqual([{ id: "ph-1" }]);
    expect((await cache.savedRecords(ANA, "owner")).records).toEqual([]);
  });

  it("move out of plain storage once, sealed, without doubling an item", async () => {
    const { sealedList } = await import("../src/sealed-list");
    storage.set("identipet.taglinks.v1", JSON.stringify([{ id: "l-1", label: "CDO-000001" }]));
    const links = sealedList<{ id: string }>("taglinks.v2", "identipet.taglinks.v1");
    expect(await links.read()).toEqual([{ id: "l-1", label: "CDO-000001" }]);
    expect(storage.has("identipet.taglinks.v1")).toBe(false);
    expect([...storage.values()].join("\n")).not.toContain("CDO-000001");
    // A crash re-runs the move: the item is not added twice.
    storage.set("identipet.taglinks.v1", JSON.stringify([{ id: "l-1", label: "CDO-000001" }]));
    expect(await links.read()).toHaveLength(1);
  });
});

describe("a shared queue that cannot be read or preserved", () => {
  it("refuses to overwrite it", async () => {
    const { sealedList } = await import("../src/sealed-list");
    const links = sealedList<{ id: string }>("taglinks.v2", "identipet.taglinks.v1");
    await links.write([{ id: "l-1" }]);
    const key = [...storage.keys()].find((k) => k.endsWith(".taglinks.v2"))!;
    storage.set(key, "garbage-that-will-not-open");
    // Preserving fails too: the copy write throws.
    const original = storage.set.bind(storage);
    storage.set = ((k: string, v: string) => {
      if (k.includes(".unreadable.")) throw new Error("disk full");
      return original(k, v);
    }) as typeof storage.set;
    try {
      expect(await links.read()).toEqual([]);
      await expect(links.write([{ id: "l-2" }])).rejects.toThrow(/not overwriting/);
      expect(storage.get(key)).toBe("garbage-that-will-not-open");
    } finally {
      storage.set = original;
    }
  });
});

describe("merging recent copies with the saved register (audit item 1)", () => {
  it("keeps sex, packBarangayId, ownerId and version when a newer list row lacks them", async () => {
    const { writeRegister } = await import("../src/register-store");
    const t0 = Date.now() - 60_000;
    const t1 = Date.now();
    await writeRegister(
      ANA,
      [
        cache.projectPet(
          {
            ...ownerDetail.pets[0],
            sex: "female",
            version: 2,
          } as never,
          t0,
          "pack",
          { ownerId: "o1", packBarangayId: "b-carmen" },
        ),
        cache.projectOwner({ ...ownerDetail } as never, t0, "pack", "b-carmen"),
      ],
      t0,
    );

    // Simulate opening PetsScreen and OwnersScreen online: summary rows have no sex, pets or packBarangayId.
    await cache.saveCopies(
      ANA,
      [
        cache.projectPet(
          {
            ...ownerDetail.pets[0],
            missing: [],
            vaccination: "current",
          },
          t1,
          "recent",
        ),
        cache.projectOwner(
          {
            id: "o1",
            name: "Maria Peñaranda",
            address: "Purok 3",
            registrationStatus: "verified",
            hasHouseholdLocation: true,
            missing: [],
            barangayId: "b-carmen",
            barangayName: "Carmen",
          },
          t1,
          "recent",
        ),
      ],
      guard(),
    );

    const pet = await cache.recallRecord(ANA, "pet", "p1");
    expect(pet).toMatchObject({
      sex: "female",
      packBarangayId: "b-carmen",
      ownerId: "o1",
      version: 2,
      vaccination: "current",
      origin: "pack",
    });

    const owner = await cache.recallRecord(ANA, "owner", "o1");
    expect(owner).toMatchObject({
      firstName: "Maria",
      lastName: "Peñaranda",
      petIds: ["p1"],
      packBarangayId: "b-carmen",
      version: 4,
      origin: "pack",
    });
  });

  it("clears an optional field when the server version genuinely advances, without dropping sex", async () => {
    const { writeRegister } = await import("../src/register-store");
    const t0 = Date.now() - 60_000;
    const t1 = Date.now();
    await writeRegister(
      ANA,
      [
        cache.projectPet(
          { ...ownerDetail.pets[0], sex: "male", markings: "white chest", version: 2 } as never,
          t0,
          "pack",
          { ownerId: "o1", packBarangayId: "b-carmen" },
        ),
      ],
      t0,
    );
    await cache.saveCopies(
      ANA,
      [
        cache.projectPet(
          { ...ownerDetail.pets[0], missing: [], markings: null, version: 3 },
          t1,
          "recent",
        ),
      ],
      guard(),
    );
    const pet = await cache.recallRecord(ANA, "pet", "p1");
    expect(pet).toMatchObject({
      sex: "male",
      markings: null,
      version: 3,
      packBarangayId: "b-carmen",
    });
  });
});

describe("concurrent vault writes (audit item 7)", () => {
  it("serialises __names updates so parallel writes never drop a key from sign-out cleanup", async () => {
    const { vaultWrite, vaultWipe, vaultRead } = await import("../src/vault");
    const names = Array.from({ length: 20 }, (_, i) => `parallel-${i}`);
    await Promise.all(names.map((name, i) => vaultWrite(ANA, name, { i })));
    await vaultWipe(ANA);
    for (const name of names) {
      expect((await vaultRead(ANA, name)).kind).toBe("empty");
    }
    expect([...storage.keys()].filter((k) => k.includes("parallel-"))).toEqual([]);
  });
});
