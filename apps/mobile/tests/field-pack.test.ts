import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher, uuid } from "./helpers/offline";

/**
 * Preparing a barangay for a field visit: bounded, filtered, and never a copy
 * of the register by accident.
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

const ANA = { profileId: "ana", deployment: "https://identipet.example" };
const CARMEN = { id: "b-carmen", name: "Carmen" };

let pack: typeof import("../src/field-pack");
let cache: typeof import("../src/record-cache");
let scope: typeof import("../src/scope");

beforeEach(async () => {
  storage.clear();
  vi.resetModules();
  (await import("../src/vault")).setCipher(testCipher());
  scope = await import("../src/scope");
  cache = await import("../src/record-cache");
  pack = await import("../src/field-pack");
  await scope.noteAuthorized(ANA);
});

function owners(count: number, barangayId = CARMEN.id) {
  return Array.from({ length: count }, (_, i) => ({
    id: `o${i}`,
    name: `Owner ${i}`,
    address: "Purok 1",
    registrationStatus: "verified",
    hasHouseholdLocation: false,
    missing: [],
    barangayId,
    barangayName: "Carmen",
  }));
}

function pets(ownerIds: string[]) {
  return ownerIds.map((ownerId, i) => ({
    id: `p${i}`,
    name: `Pet ${i}`,
    species: "dog",
    breed: null,
    color: null,
    markings: null,
    age: "1 year",
    ownerName: `Owner ${i}`,
    registrationStatus: "verified",
    vaccination: "current",
    missing: [],
    ownerId,
  }));
}

function pages<T>(rows: T[], size = 50) {
  const pageCount = Math.max(1, Math.ceil(rows.length / size));
  const calls: number[] = [];
  const fetch = vi.fn(async (page: number) => {
    calls.push(page);
    return {
      kind: "ok" as const,
      data: {
        rows: rows.slice((page - 1) * size, page * size),
        total: rows.length,
        page,
        pageCount,
      },
    };
  });
  return { fetch, calls };
}

describe("preparing a barangay", () => {
  it("saves its households and animals, linked, and says the barangay is complete", async () => {
    const o = owners(3);
    const result = await pack.prepareBarangay(
      ANA,
      CARMEN,
      { owners: pages(o).fetch as never, pets: pages(pets(o.map((x) => x.id))).fetch as never },
      scope.currentGeneration(),
    );
    expect(result).toMatchObject({ kind: "prepared", owners: 3, pets: 3, complete: true });
    const saved = (await cache.savedRecords(ANA, "owner")).records;
    expect(saved).toHaveLength(3);
    expect(saved.find((r) => r.id === "o1")?.petIds).toEqual(["p1"]);
    expect(JSON.stringify(saved)).not.toContain("Purok 1");
  });

  it("refuses, saving nothing, when the server ignores the barangay filter", async () => {
    const o = [...owners(2), ...owners(1, "b-elsewhere").map((x) => ({ ...x, id: "z" }))];
    const result = await pack.prepareBarangay(
      ANA,
      CARMEN,
      { owners: pages(o).fetch as never, pets: pages([]).fetch as never },
      scope.currentGeneration(),
    );
    expect(result.kind).toBe("unsupported");
    expect((await cache.savedRecords(ANA, "owner")).records).toEqual([]);
  });

  it("stops at its row limit, with the server's 25-row pages, and says only part fits", async () => {
    const o = owners(400);
    const ownerPages = pages(o, 25);
    const result = await pack.prepareBarangay(
      ANA,
      CARMEN,
      { owners: ownerPages.fetch as never, pets: pages([]).fetch as never },
      scope.currentGeneration(),
    );
    expect(ownerPages.calls.length).toBe(12);
    expect(result).toMatchObject({
      kind: "prepared",
      owners: 300,
      complete: false,
      totalOwners: 400,
    });
  });

  it("a partial refresh removes nothing", async () => {
    const o = owners(3);
    await pack.prepareBarangay(
      ANA,
      CARMEN,
      { owners: pages(o).fetch as never, pets: pages([]).fetch as never },
      scope.currentGeneration(),
    );
    // Next time the pets read fails half-way: nothing is taken as deleted.
    const failing = {
      owners: pages(owners(1)).fetch as never,
      pets: (async () => ({ kind: "offline", message: "no signal" })) as never,
    };
    const result = await pack.prepareBarangay(ANA, CARMEN, failing, scope.currentGeneration());
    expect(result.kind).toBe("offline");
    expect((await cache.savedRecords(ANA, "owner")).records).toHaveLength(3);
  });

  it("a session change during preparation saves nothing", async () => {
    const o = owners(2);
    const generation = scope.currentGeneration();
    const result = await pack.prepareBarangay(
      ANA,
      CARMEN,
      {
        owners: (async (page: number) => {
          scope.advanceGeneration(); // signed out mid-way
          return pages(o).fetch(page);
        }) as never,
        pets: pages([]).fetch as never,
      },
      generation,
    );
    expect(result.kind).toBe("superseded");
    expect((await cache.savedRecords(ANA, "owner")).records).toEqual([]);
  });
});
