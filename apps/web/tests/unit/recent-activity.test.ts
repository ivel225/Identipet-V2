import { beforeEach, describe, expect, it } from "vitest";
import {
  activitySnapshot,
  clearRecentActivity,
  normaliseTypedTagLabel,
  readRecentLookups,
  readRecentSearches,
  rememberLookup,
  rememberSearch,
} from "@/lib/session/recent-activity";

const storage = {
  values: new Map<string, string>(),
  get length() {
    return this.values.size;
  },
  clear() {
    this.values.clear();
  },
  getItem(key: string) {
    return this.values.get(key) ?? null;
  },
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  },
  removeItem(key: string) {
    this.values.delete(key);
  },
  setItem(key: string, value: string) {
    this.values.set(key, value);
  },
};
const searches = (profileId: string) =>
  readRecentSearches(activitySnapshot(storage, "search", profileId));
const lookups = (profileId: string) =>
  readRecentLookups(activitySnapshot(storage, "lookup", profileId));

beforeEach(() => storage.clear());

describe("tab-scoped recent activity", () => {
  it("keeps eight unique searches, most recent first, scoped by account", () => {
    for (let index = 0; index < 10; index++)
      rememberSearch(storage, "officer-a", `Household ${index}`);
    rememberSearch(storage, "officer-a", " household 4 ");
    expect(searches("officer-a")).toEqual([
      "household 4",
      "Household 9",
      "Household 8",
      "Household 7",
      "Household 6",
      "Household 5",
      "Household 3",
      "Household 2",
    ]);
    expect(searches("officer-b")).toEqual([]);
  });

  it("keeps only printed labels and outcome/time for NFC scans", () => {
    const token = "a1".repeat(16);
    rememberLookup(storage, "officer-a", "typed", token, { result: "unknown" }, 1);
    rememberLookup(storage, "officer-a", "typed", "cdo-000123", { result: "unknown" }, 2);
    rememberLookup(storage, "officer-a", "nfc", token, { result: "unknown" }, 3);
    rememberLookup(
      storage,
      "officer-a",
      "nfc",
      token,
      { result: "unassigned", label: "cdo-000124", awaitingVerification: true },
      4,
    );
    expect(lookups("officer-a")).toEqual([
      { label: "CDO-000124", result: "unassigned", at: 4 },
      { label: null, result: "unknown", at: 3 },
      { label: "CDO-000123", result: "unknown", at: 2 },
    ]);
    expect(lookups("officer-b")).toEqual([]);
    expect(JSON.stringify([...storage.values])).not.toContain(token);
  });

  it("moves a repeated printed ID or NFC outcome to the top with its latest time", () => {
    rememberLookup(storage, "officer-a", "typed", "CDO-42", { result: "unknown" }, 1);
    rememberLookup(storage, "officer-a", "nfc", null, { result: "unknown" }, 2);
    rememberLookup(storage, "officer-a", "typed", "cdo 42", { result: "offline" }, 3);
    rememberLookup(storage, "officer-a", "nfc", null, { result: "unknown" }, 4);
    expect(lookups("officer-a")).toEqual([
      { label: null, result: "unknown", at: 4 },
      { label: "CDO-42", result: "offline", at: 3 },
    ]);
  });

  it("drops tokens from search history, including tokens inside pasted text", () => {
    const token = "0123456789abcdef".repeat(2);
    for (const query of [token, `Found identipet:v1:${token}`, `tag ${token}`]) {
      rememberSearch(storage, "officer-a", query);
    }
    expect(searches("officer-a")).toEqual([]);
  });

  it("clears one list on request and all profile histories on sign-out", () => {
    rememberSearch(storage, "officer-a", "Reyes");
    rememberSearch(storage, "officer-b", "Bantay");
    rememberLookup(storage, "officer-a", "typed", "123", { result: "unknown" }, 1);
    storage.setItem("unrelated", "keep");
    clearRecentActivity(storage, { kind: "search", profileId: "officer-a" });
    expect(searches("officer-a")).toEqual([]);
    expect(searches("officer-b")).toEqual(["Bantay"]);
    expect(lookups("officer-a")).toHaveLength(1);
    clearRecentActivity(storage);
    expect(lookups("officer-a")).toEqual([]);
    expect(searches("officer-b")).toEqual([]);
    expect(storage.getItem("unrelated")).toBe("keep");
  });

  it("handles malformed tab storage", () => {
    expect(readRecentSearches("not JSON")).toEqual([]);
    expect(readRecentLookups('[{"at":1,"result":"invented"}]')).toEqual([]);
  });
});

describe("printed label normalisation", () => {
  it.each([
    [" 123 ", "CDO-000123"],
    ["000001", "CDO-000001"],
    [" cdo-000123 ", "CDO-000123"],
    ["CDO-42", "CDO-42"],
    ["cdo 7", "CDO-7"],
    ["CDO7", "CDO-7"],
    ["1234567", null],
    ["", null],
    ["identipet:v1:" + "a1".repeat(16), null],
    ["a1".repeat(16), null],
    ["CDO - 123", null],
  ])("%s becomes %s", (value, expected) => {
    expect(normaliseTypedTagLabel(value)).toBe(expected);
  });
});
