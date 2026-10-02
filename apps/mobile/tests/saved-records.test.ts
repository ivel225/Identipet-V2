import { describe, expect, it, vi } from "vitest";

/**
 * The lists' way back to saved copies when there is no signal.
 *
 * The cipher is stood in for (record-cache.test.ts covers the text either side
 * of it); what matters here is which copies a list is offered: only its own
 * kind, only fresh ones, and none at all once the person signs out.
 */

const store = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => store.get(key) ?? null,
    setItem: async (key: string, value: string) => void store.set(key, value),
    removeItem: async (key: string) => void store.delete(key),
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => "key",
  setItemAsync: async () => undefined,
}));
vi.mock("expo-crypto", () => ({
  AESEncryptionKey: { import: async () => ({}), generate: async () => ({}) },
  // As on Android: bytes only. A base64 string here is the bug this guards.
  AESSealedData: {
    fromCombined: (sealed: unknown) => {
      if (typeof sealed === "string") throw new Error("Value is a string, expected an Object");
      return sealed;
    },
  },
  aesEncryptAsync: async (bytes: Uint8Array) => ({
    combined: async () => Buffer.from(bytes).toString("base64"),
  }),
  aesDecryptAsync: async (sealed: Uint8Array) => sealed,
}));

const { base64Bytes, forgetAllRecords, recallRecord, rememberRecord, savedRecords } =
  await import("../src/record-cache");

it("decodes base64 to the same bytes Node does", () => {
  const sample = Buffer.from([0, 1, 127, 128, 254, 255, 0xc3, 0xb1]);
  expect([...base64Bytes(sample.toString("base64"))]).toEqual([...sample]);
});

describe("savedRecords", () => {
  it("offers a list only its own kind", async () => {
    await rememberRecord("pet", "p1", { name: "Axle" });
    await rememberRecord("owner", "o1", { name: "Peñaranda" });

    const pets = await savedRecords<{ name: string }>("pet");
    expect(pets.map((p) => [p.id, p.data.name])).toEqual([["p1", "Axle"]]);

    // And the record screen's own way back opens it too.
    expect((await recallRecord<{ name: string }>("pet", "p1"))?.data.name).toBe("Axle");

    const owners = await savedRecords<{ name: string }>("owner");
    expect(owners.map((o) => o.data.name)).toEqual(["Peñaranda"]);
  });

  it("skips a copy that will not open, and keeps the rest", async () => {
    const index = JSON.parse(store.get("identipet.records.v1")!);
    index["pet:broken"] = { savedAt: Date.now(), sealed: "bm90IGpzb24=" }; // "not json"
    store.set("identipet.records.v1", JSON.stringify(index));

    expect((await savedRecords("pet")).map((p) => p.id)).toEqual(["p1"]);
  });

  it("leaves out copies a week old", async () => {
    const index = JSON.parse(store.get("identipet.records.v1")!);
    index["pet:p1"].savedAt = Date.now() - 8 * 24 * 60 * 60 * 1000;
    store.set("identipet.records.v1", JSON.stringify(index));

    expect((await savedRecords("pet")).map((p) => p.id)).not.toContain("p1");
  });

  it("offers nothing after sign-out", async () => {
    await forgetAllRecords();
    expect(await savedRecords("owner")).toEqual([]);
  });
});
