import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

/**
 * Item 5 of the revision brief: offline, "Write to tag" must always produce the
 * next Tag ID, never one this phone has already seen, and keep the chosen pet.
 */

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
    multiRemove: async (keys: string[]) => keys.forEach((k) => storage.delete(k)),
    getAllKeys: async () => [...storage.keys()],
  },
}));
const secure = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  getItemAsync: async (k: string) => secure.get(k) ?? null,
  deleteItemAsync: async (k: string) => void secure.delete(k),
}));
let n = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () => `op-${++n}`,
  getRandomBytes: (count: number) =>
    Uint8Array.from({ length: count }, (_, i) => (i * 13 + n) & 255),
}));
const registerOfflineTag = vi.fn();
const fetchStockTags = vi.fn();
vi.mock("../src/api", () => ({
  registerOfflineTag: (...args: unknown[]) => registerOfflineTag(...args),
  linkTagToPet: vi.fn(),
  fetchStockTags: (...args: unknown[]) => fetchStockTags(...args),
}));

(await import("../src/vault")).setCipher(testCipher());

const stage = await import("../src/tag-assign-stage");
const tags = await import("../src/offline-tags");
const stockCache = await import("../src/stock-cache");
const tagLinks = await import("../src/tag-links");

const SERVER = "https://identipet.example";
const OWNER = { profileId: "me", baseUrl: SERVER, displayName: "Dr Santos" };

beforeEach(async () => {
  storage.clear();
  secure.clear();
  n = 0;
  registerOfflineTag.mockReset();
  fetchStockTags.mockReset();
  await stockCache.forgetStock();
});

describe("reserving a Tag ID when the server cannot be used", () => {
  it("numbers on the phone when the request reports no connection", () => {
    expect(stage.reserveRoute({ kind: "offline" }, false)).toBe("number_offline");
  });

  it("numbers on the phone when the request throws (network error or timeout)", () => {
    expect(stage.reserveRoute({ kind: "threw" }, false)).toBe("number_offline");
  });

  it("numbers on the phone when a captive portal or a down server answers instead", () => {
    for (const status of [408, 429, 500, 502, 503, 504, 511]) {
      expect(stage.reserveRoute({ kind: "refused", status }, false)).toBe("number_offline");
    }
  });

  it("still refuses when the server itself says no", () => {
    for (const status of [400, 401, 403, 409, 422]) {
      expect(stage.reserveRoute({ kind: "refused", status }, false)).toBe("refused");
    }
  });

  it("never rewrites a tag holding unknown data without a connection", () => {
    expect(stage.reserveRoute({ kind: "offline" }, true)).toBe("needs_connection");
    expect(stage.reserveRoute({ kind: "threw" }, true)).toBe("needs_connection");
    expect(stage.reserveRoute({ kind: "refused", status: 503 }, true)).toBe("needs_connection");
  });

  it("uses an ID the server issued", () => {
    expect(stage.reserveRoute({ kind: "issued" }, false)).toBe("use_issued");
  });
});

describe("the next proposed ID offline", () => {
  it("is past every ID in the saved register, even with no saved Tag storage", async () => {
    const known = await tags.knownTagLabels({
      stock: null,
      register: ["CDO-000021", "CDO-000004"],
    });
    expect(tags.nextProposedLabel(known)).toBe("CDO-000022");
  });

  it("never repeats a number this phone registered earlier, even after it is acknowledged", async () => {
    const first = await tags.prepareOfflineTag("CDO-000030", OWNER);
    await tags.markOfflineTagConfirmed(first.id);
    registerOfflineTag.mockResolvedValueOnce({
      kind: "registered",
      tagId: "t1",
      label: "CDO-000031",
      renumbered: true,
      status: "active",
      message: "",
    });
    await tags.drainOfflineTags({ baseUrl: SERVER, role: "veterinary_staff", profileId: "me" });
    await tags.acknowledgeRenumber(first.id);
    // Settled numberings leave the Queue, but their numbers stay used.
    expect((await tags.offlineTags()).length).toBe(0);
    const known = await tags.knownTagLabels({ stock: null, register: [] });
    expect(tags.nextProposedLabel(known)).toBe("CDO-000032");
  });
});

describe("the pet chosen while writing offline", () => {
  it("builds a queued link to the offline numbering for the chosen pet", () => {
    expect(
      stage.offlineLinkFor({
        tagId: "offline:op-9",
        label: "CDO-000022",
        payload: "identipet:v1:00",
        petId: "pet-1",
        petName: "Max",
        offlineId: "op-9",
      }),
    ).toEqual({ petId: "pet-1", petName: "Max", label: "CDO-000022", offlineTagId: "op-9" });
  });

  it("queues nothing for a tag going into storage", () => {
    expect(
      stage.offlineLinkFor({
        tagId: "offline:op-9",
        label: "CDO-000022",
        payload: "identipet:v1:00",
        petId: null,
        petName: null,
        offlineId: "op-9",
      }),
    ).toBeNull();
  });

  it("is not dropped when the ID is numbered on the phone", () => {
    const screen = readFileSync(join(__dirname, "../src/components/tag-assign.tsx"), "utf8");
    const numbering = screen.slice(screen.indexOf("async function numberOffline"));
    const body = numbering.slice(0, numbering.indexOf("\n  }\n"));
    expect(body).not.toMatch(/petId:\s*null/);
    expect(body).toMatch(/chosenPet/);
  });
});

describe("exposing local stock rows for Tag Storage", () => {
  it("localStockRows and stockWithSavedCopy expose confirmed and optional unconfirmed local stock rows cleanly", async () => {
    const failed = await tags.prepareOfflineTag("CDO-000094", OWNER);
    await tags.markOfflineTagConfirmed(failed.id);
    registerOfflineTag.mockResolvedValueOnce({ kind: "refused", status: 409, message: "Bad" });
    await tags.drainOfflineTags({ baseUrl: SERVER, role: "veterinary_staff", profileId: "me" });

    await tags.prepareOfflineTag("CDO-000090", OWNER);
    const writing = await tags.prepareOfflineTag("CDO-000091", OWNER);
    await tags.markOfflineTagWriting(writing.id);

    const confirmed = await tags.prepareOfflineTag("CDO-000092", OWNER);
    await tags.markOfflineTagConfirmed(confirmed.id);
    const linked = await tags.prepareOfflineTag("CDO-000093", OWNER);
    await tags.markOfflineTagConfirmed(linked.id);
    await tagLinks.enqueueTagLink({ petId: "pet-1", label: "CDO-000093", offlineTagId: linked.id });

    fetchStockTags.mockResolvedValue({ kind: "offline", message: "No signal" });
    const confirmedOnly = await stockCache.localStockRows("me", SERVER);
    expect(confirmedOnly.map((r) => ({ label: r.label, status: r.status }))).toEqual([
      { label: "CDO-000092", status: "active" },
    ]);

    const withUnconfirmed = await stockCache.stockWithSavedCopy(
      { baseUrl: SERVER, role: "veterinary_staff" },
      "me",
      { includeUnconfirmed: true },
    );
    expect(withUnconfirmed.kind).toBe("ok");
    if (withUnconfirmed.kind !== "ok") throw new Error("expected local stock rows");
    expect(withUnconfirmed.data.rows.map((r) => ({ label: r.label, status: r.status }))).toEqual([
      { label: "CDO-000091", status: "issued" },
      { label: "CDO-000092", status: "active" },
    ]);
  });
});

describe("remembering seen online stock labels across replacement and expiry", () => {
  const row = (label: string) => ({ id: `tag-${label}`, label, status: "active", issuedAt: null });

  it("does not reuse a CDO label seen in an earlier stock snapshot after the snapshot is replaced with empty rows", async () => {
    await stockCache.keepStock(SERVER, [row("CDO-000025")]);
    await stockCache.keepStock(SERVER, []);

    const seen = await (
      stockCache as unknown as { seenStockLabels: (b: string) => Promise<string[]> }
    ).seenStockLabels(SERVER);
    const known = await (
      tags.knownTagLabels as unknown as (s: {
        stock: readonly { label: string | null }[] | null;
        seen?: readonly (string | null)[];
        register: readonly (string | null)[];
        baseUrl?: string;
      }) => Promise<string[]>
    )({
      stock: (await stockCache.savedStock(SERVER))?.rows ?? null,
      seen,
      register: [],
      baseUrl: SERVER,
    });
    expect(tags.nextProposedLabel(known)).toBe("CDO-000026");
  });

  it("does not reuse a CDO or custom label after the 7-day stock snapshot expires", async () => {
    await stockCache.keepStock(SERVER, [row("CDO-000040"), row("BATCH7-0012")]);
    const expiredAt = Date.now() + 8 * 86_400_000;
    expect(await stockCache.savedStock(SERVER, expiredAt)).toBeNull();

    const seen = await (
      stockCache as unknown as { seenStockLabels: (b: string) => Promise<string[]> }
    ).seenStockLabels(SERVER);
    expect(seen).toContain("CDO-000040");
    expect(seen).toContain("BATCH7-0012");

    const known = await (
      tags.knownTagLabels as unknown as (s: {
        stock: readonly { label: string | null }[] | null;
        seen?: readonly (string | null)[];
        register: readonly (string | null)[];
        baseUrl?: string;
      }) => Promise<string[]>
    )({
      stock: (await stockCache.savedStock(SERVER, expiredAt))?.rows ?? null,
      seen,
      register: [],
      baseUrl: SERVER,
    });
    expect(tags.nextProposedLabel(known)).toBe("CDO-000041");
  });

  it("isolates seen online labels per deployment", async () => {
    await stockCache.keepStock("https://other.example", [row("CDO-000999")]);
    const seenHere = await (
      stockCache as unknown as { seenStockLabels: (b: string) => Promise<string[]> }
    ).seenStockLabels(SERVER);
    expect(seenHere).toEqual([]);
  });

  it("handles lowercase and 7-digit CDO labels in nextProposedLabel", () => {
    expect(tags.nextProposedLabel(["cdo-000010", "CDO-1000000"])).toBe("CDO-1000001");
  });
});
