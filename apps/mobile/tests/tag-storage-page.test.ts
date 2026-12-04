import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

/**
 * Tag Storage, one page at a time, and the tags numbered on this phone with no
 * signal. Those exist only here until the phone syncs, so the screen has to
 * show them from the phone's own queue, marked as waiting, and must not let a
 * one-page read replace the whole saved list the offline form depends on.
 */

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
const secure = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  getItemAsync: async (k: string) => secure.get(k) ?? null,
  deleteItemAsync: async (k: string) => void secure.delete(k),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "link-1" }));

const fetchStockTags = vi.fn();
vi.mock("../src/api", () => ({
  fetchStockTags: (...args: unknown[]) => fetchStockTags(...args),
  linkTagToPet: vi.fn(),
}));

(await import("../src/vault")).setCipher(testCipher());

const { stockPageWithLocal, savedStock, forgetStock } = await import("../src/stock-cache");
const { enqueueTagLink } = await import("../src/tag-links");

const SERVER = "https://identipet.example";
const IDENTITY = { baseUrl: SERVER, role: "veterinary_staff" as const, accessToken: "t" };
const tag = (n: number) => ({
  id: `tag-${n}`,
  label: `CDO-${String(n).padStart(6, "0")}`,
  status: "active",
  issuedAt: null,
});
const ALL = Array.from({ length: 45 }, (_, i) => tag(i + 1));
const OFFLINE = { kind: "offline", message: "No connection." };

/** The server: a page when asked for one, everything when not. */
function serverWith(rows = ALL) {
  fetchStockTags.mockImplementation(async (_identity: unknown, page?: number) => {
    if (page === undefined) return { kind: "ok", data: { rows } };
    const start = (page - 1) * 20;
    return {
      kind: "ok",
      data: {
        rows: rows.slice(start, start + 20),
        readyCount: rows.length,
        total: rows.length,
        page,
        pageSize: 20,
        pageCount: Math.max(1, Math.ceil(rows.length / 20)),
      },
    };
  });
}

const numbered = (stage: string, over: Record<string, unknown> = {}) => ({
  id: "op-off",
  owner: { profileId: "me", baseUrl: SERVER, displayName: "Dr Santos" },
  proposedLabel: "CDO-000046",
  stage,
  sync: "pending",
  createdAt: 1_000_000_000_000,
  ...over,
});
const keepNumbered = (...tags: unknown[]) =>
  storage.set("identipet.offlinetags.v1", JSON.stringify(tags));

beforeEach(async () => {
  storage.clear();
  fetchStockTags.mockReset();
  await forgetStock();
});

describe("one page of Tag Storage", () => {
  it("asks the server for the page wanted and shows the server's totals", async () => {
    serverWith();
    const result = await stockPageWithLocal(IDENTITY, "me", 3);
    if (result.kind !== "ok") throw new Error("expected a page");

    expect(fetchStockTags).toHaveBeenCalledWith(IDENTITY, 3);
    expect(result.data.rows.map((t) => t.label)).toEqual([
      "CDO-000041",
      "CDO-000042",
      "CDO-000043",
      "CDO-000044",
      "CDO-000045",
    ]);
    expect(result.data).toMatchObject({ total: 45, page: 3, pageCount: 3, offline: false });
  });

  it("does not let a one-page read replace the whole saved list", async () => {
    serverWith();
    await stockPageWithLocal(IDENTITY, "me", 2);
    // The saved copy is refreshed from the whole list, in the background.
    await vi.waitFor(async () => expect((await savedStock(SERVER))?.rows).toHaveLength(45));
  });

  it("cuts the pages itself when an older server sends everything", async () => {
    fetchStockTags.mockResolvedValue({ kind: "ok", data: { rows: ALL } });
    const result = await stockPageWithLocal(IDENTITY, "me", 3);
    if (result.kind !== "ok") throw new Error("expected a page");

    expect(result.data.rows).toHaveLength(5);
    expect(result.data).toMatchObject({ total: 45, page: 3, pageCount: 3 });
    expect((await savedStock(SERVER))?.rows).toHaveLength(45);
  });

  it("pages the saved copy when there is no signal", async () => {
    serverWith();
    await stockPageWithLocal(IDENTITY, "me", 1);
    await vi.waitFor(async () => expect(await savedStock(SERVER)).not.toBeNull());
    fetchStockTags.mockResolvedValue(OFFLINE);

    const result = await stockPageWithLocal(IDENTITY, "me", 2);
    if (result.kind !== "ok") throw new Error("expected the saved copy");
    expect(result.data.rows[0]?.label).toBe("CDO-000021");
    expect(result.data).toMatchObject({ total: 45, page: 2, pageCount: 3, offline: true });
  });

  it("still says offline when nothing was ever saved and nothing is waiting", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    expect((await stockPageWithLocal(IDENTITY, "me", 1)).kind).toBe("offline");
  });
});

describe("tags numbered on this phone, before they sync", () => {
  it("show in Tag Storage with no signal and no saved list, marked as waiting", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    keepNumbered(numbered("confirmed"));

    const result = await stockPageWithLocal(IDENTITY, "me", 1);
    if (result.kind !== "ok") throw new Error("expected the local tag");
    expect(result.data.rows).toEqual([]);
    expect(result.data.local).toEqual([
      expect.objectContaining({ label: "CDO-000046", status: "active", offlineTagId: "op-off" }),
    ]);
    expect(result.data.offline).toBe(true);
  });

  it("show beside the server's page while online, before the phone has synced them", async () => {
    serverWith();
    keepNumbered(numbered("confirmed"));

    const result = await stockPageWithLocal(IDENTITY, "me", 1);
    if (result.kind !== "ok") throw new Error("expected a page");
    expect(result.data.rows).toHaveLength(20);
    expect(result.data.local.map((t) => t.label)).toEqual(["CDO-000046"]);
    // The server's numbers are the server's: the waiting tag is not counted in them.
    expect(result.data.total).toBe(45);
  });

  it("include a tag written but not yet read back, as not ready", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    keepNumbered(numbered("written"));

    const result = await stockPageWithLocal(IDENTITY, "me", 1);
    if (result.kind !== "ok") throw new Error("expected the local tag");
    expect(result.data.local[0]).toMatchObject({ label: "CDO-000046", status: "issued" });
  });

  it("leave out a tag already chosen for an animal, which is not stock any more", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    keepNumbered(numbered("confirmed"));
    await enqueueTagLink({
      petClientOperationId: "op-pet",
      label: "CDO-000046",
      offlineTagId: "op-off",
    });

    expect((await stockPageWithLocal(IDENTITY, "me", 1)).kind).toBe("offline");
  });

  it("belong to the account that numbered them, not the next one on the phone", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    keepNumbered(numbered("confirmed"));

    expect((await stockPageWithLocal(IDENTITY, "someone-else", 1)).kind).toBe("offline");
  });

  it("are not shown to an account the server has refused", async () => {
    fetchStockTags.mockResolvedValue({ kind: "refused", message: "No.", status: 403 });
    keepNumbered(numbered("confirmed"));

    expect((await stockPageWithLocal(IDENTITY, "me", 1)).kind).toBe("refused");
  });
});
