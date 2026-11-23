import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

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

const ANA = { profileId: "ana", deployment: "https://identipet.example" };
const LITO = { profileId: "lito", deployment: "https://identipet.example" };

let recents: typeof import("../src/recents");
let cache: typeof import("../src/record-cache");

beforeEach(async () => {
  storage.clear();
  vi.resetModules();
  (await import("../src/vault")).setCipher(testCipher());
  recents = await import("../src/recents");
  cache = await import("../src/record-cache");
});

describe("recent searches and lookups", () => {
  it("keeps the last eight, newest first, without repeats", async () => {
    for (let i = 1; i <= 10; i++)
      await recents.rememberRecent(ANA, "search", { text: `term ${i}` });
    await recents.rememberRecent(ANA, "search", { text: "TERM 9" });
    const list = await recents.recentEntries(ANA, "search");
    expect(list).toHaveLength(8);
    expect(list[0]?.text).toBe("TERM 9");
    expect(list.filter((e) => e.text.toLowerCase() === "term 9")).toHaveLength(1);
  });

  it("are this account's only, sealed, and gone on sign-out", async () => {
    await recents.rememberRecent(ANA, "search", { text: "Peñaranda" });
    expect(await recents.recentEntries(LITO, "search")).toEqual([]);
    expect([...storage.values()].join("\n")).not.toContain("Peñaranda");
    await cache.wipeReadCopies(ANA);
    expect(await recents.recentEntries(ANA, "search")).toEqual([]);
  });

  it("keeps collar taps apart by outcome, with no code", async () => {
    await recents.rememberRecent(ANA, "lookup", { text: recents.NFC_READ, outcome: "known" });
    await recents.rememberRecent(ANA, "lookup", { text: recents.NFC_READ, outcome: "no such tag" });
    await recents.rememberRecent(ANA, "lookup", { text: recents.NFC_READ, outcome: "known" });
    const list = await recents.recentEntries(ANA, "lookup");
    expect(list.map((e) => e.outcome)).toEqual(["known", "no such tag"]);
    expect(recents.isPrintedId(recents.NFC_READ)).toBe(false);
  });

  it("can be cleared", async () => {
    await recents.rememberRecent(ANA, "lookup", { text: "CDO-000001", outcome: "known" });
    await recents.clearRecents(ANA, "lookup");
    expect(await recents.recentEntries(ANA, "lookup")).toEqual([]);
  });
});

describe("a typed tag ID", () => {
  it.each([
    ["123", "CDO-000123"],
    ["cdo-7", "CDO-7"],
    ["CDO-42", "CDO-42"],
    ["CDO 000042", "CDO-000042"],
    ["CDO-000001", "CDO-000001"],
    ["a1b2c3d4e5f60718293a4b5c6d7e8f90", "a1b2c3d4e5f60718293a4b5c6d7e8f90"],
  ])("%s is read as %s", (input, expected) => {
    expect(recents.normaliseTagId(input)).toBe(expected);
  });
});

describe("what may be remembered as a lookup", () => {
  it("is a printed ID, never a tag's code", () => {
    expect(recents.isPrintedId("CDO-000123")).toBe(true);
    expect(recents.isPrintedId("a1b2c3d4e5f60718293a4b5c6d7e8f90")).toBe(false);
    expect(recents.isPrintedId("identipet:v1:a1b2c3d4e5f60718293a4b5c6d7e8f90")).toBe(false);
  });

  it("keeps no tag code typed into the search box either", async () => {
    await recents.rememberRecent(ANA, "search", { text: "a1b2c3d4e5f60718293a4b5c6d7e8f90" });
    await recents.rememberRecent(ANA, "search", { text: "identipet:v1:abc" });
    await recents.rememberRecent(ANA, "search", { text: "Found identipet:v1:abc" });
    await recents.rememberRecent(ANA, "search", {
      text: "tag a1b2c3d4e5f60718293a4b5c6d7e8f90 Bantay",
    });
    expect(await recents.recentEntries(ANA, "search")).toEqual([]);
  });
});
