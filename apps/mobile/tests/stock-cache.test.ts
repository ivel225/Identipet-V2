import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

/**
 * Tag storage, saved on the phone for registering offline.
 *
 * Kept from every successful read, offered only when the server cannot be
 * reached, dropped on a refusal or after seven days, and never offering a tag
 * this phone has already chosen for a queued animal.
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

// The shared queues are sealed (sealed-list.ts); a transparent cipher stands in.
(await import("../src/vault")).setCipher(testCipher());

const { savedStock, stockWithSavedCopy, refreshStockQuietly, forgetStock, savedAgo } =
  await import("../src/stock-cache");
const { enqueueTagLink } = await import("../src/tag-links");

const SERVER = "https://identipet.example";
const IDENTITY = { baseUrl: SERVER, role: "veterinary_staff" as const, accessToken: "t" };
const tag = (label: string) => ({ id: label, label, status: "active", issuedAt: null });
const LIVE = { kind: "ok", data: { rows: [tag("CDO-000001"), tag("CDO-000002")] } };
const OFFLINE = { kind: "offline", message: "No connection." };

beforeEach(async () => {
  storage.clear();
  fetchStockTags.mockReset();
  await forgetStock();
});

describe("saving Tag storage", () => {
  it("keeps every successful read, and answers live while online", async () => {
    fetchStockTags.mockResolvedValue(LIVE);
    const result = await stockWithSavedCopy(IDENTITY);

    expect(result).toEqual({ kind: "ok", data: { rows: LIVE.data.rows, savedAt: null } });
    expect((await savedStock(SERVER))?.rows.map((t) => t.label)).toEqual([
      "CDO-000001",
      "CDO-000002",
    ]);
  });

  it("offers the saved list, with its age, when there is no connection", async () => {
    fetchStockTags.mockResolvedValueOnce(LIVE).mockResolvedValueOnce(OFFLINE);
    await stockWithSavedCopy(IDENTITY);
    const offline = await stockWithSavedCopy(IDENTITY);

    expect(offline.kind).toBe("ok");
    if (offline.kind !== "ok") return;
    expect(offline.data.rows).toHaveLength(2);
    expect(typeof offline.data.savedAt).toBe("number");
  });

  it("says offline, not an empty list, when nothing was ever saved", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    expect((await stockWithSavedCopy(IDENTITY)).kind).toBe("offline");
  });

  it("does not offer a tag already chosen for an animal waiting in the queue", async () => {
    fetchStockTags.mockResolvedValueOnce(LIVE).mockResolvedValueOnce(OFFLINE);
    await stockWithSavedCopy(IDENTITY);
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000001" });

    const offline = await stockWithSavedCopy(IDENTITY);
    if (offline.kind !== "ok") throw new Error("expected the saved list");
    expect(offline.data.rows.map((t) => t.label)).toEqual(["CDO-000002"]);
  });

  it("drops the copy when Tag storage is refused", async () => {
    fetchStockTags.mockResolvedValueOnce(LIVE).mockResolvedValueOnce({
      kind: "refused",
      message: "Tag storage was refused.",
      status: 403,
    });
    await stockWithSavedCopy(IDENTITY);
    const refused = await stockWithSavedCopy(IDENTITY);

    expect(refused.kind).toBe("refused");
    expect(await savedStock(SERVER)).toBeNull();
  });

  it("ignores a copy from another server", async () => {
    fetchStockTags.mockResolvedValue(LIVE);
    await stockWithSavedCopy(IDENTITY);
    expect(await savedStock("https://other.example")).toBeNull();
  });

  it("stops offering a copy after seven days", async () => {
    fetchStockTags.mockResolvedValue(LIVE);
    await stockWithSavedCopy(IDENTITY);
    const eightDays = Date.now() + 8 * 24 * 60 * 60 * 1000;
    expect(await savedStock(SERVER, eightDays)).toBeNull();
  });

  it("is wiped by forgetStock, which sign-in and sign-out call", async () => {
    fetchStockTags.mockResolvedValue(LIVE);
    await stockWithSavedCopy(IDENTITY);
    await forgetStock();
    expect(await savedStock(SERVER)).toBeNull();
  });
});

describe("refreshing from the sync", () => {
  it("refreshes at most every five minutes", async () => {
    fetchStockTags.mockResolvedValue(LIVE);
    const start = 1_000_000_000_000;
    await refreshStockQuietly(IDENTITY, { now: start });
    await refreshStockQuietly(IDENTITY, { now: start + 60_000 });
    expect(fetchStockTags).toHaveBeenCalledTimes(1);

    await refreshStockQuietly(IDENTITY, { now: start + 5 * 60_000 });
    expect(fetchStockTags).toHaveBeenCalledTimes(2);
  });

  it("stops asking after a refusal, until the next sign-in", async () => {
    fetchStockTags.mockResolvedValue({ kind: "refused", message: "No.", status: 403 });
    const start = 1_000_000_000_000;
    await refreshStockQuietly(IDENTITY, { now: start });
    await refreshStockQuietly(IDENTITY, { now: start + 10 * 60_000 });
    expect(fetchStockTags).toHaveBeenCalledTimes(1);

    await forgetStock();
    await refreshStockQuietly(IDENTITY, { now: start + 20 * 60_000 });
    expect(fetchStockTags).toHaveBeenCalledTimes(2);
  });

  it("never throws, even when the request does", async () => {
    fetchStockTags.mockRejectedValue(new Error("timeout"));
    await expect(
      refreshStockQuietly(IDENTITY, { now: 1_000_000_000_000 }),
    ).resolves.toBeUndefined();
  });
});

describe("what Codex's review found", () => {
  it("keeps the copy, and keeps refreshing, after a passing server error", async () => {
    fetchStockTags
      .mockResolvedValueOnce(LIVE)
      .mockResolvedValueOnce({ kind: "refused", message: "Too many.", status: 429 })
      .mockResolvedValue(LIVE);
    await stockWithSavedCopy(IDENTITY);
    await refreshStockQuietly(IDENTITY, { now: 1_000_000_000_000 });
    expect(await savedStock(SERVER)).not.toBeNull();

    await refreshStockQuietly(IDENTITY, { now: 1_000_000_000_000 + 5 * 60_000 });
    expect(fetchStockTags).toHaveBeenCalledTimes(3);
  });

  it("does not write back a list that arrives after the session ended", async () => {
    let answer: (value: unknown) => void = () => undefined;
    fetchStockTags.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const pending = stockWithSavedCopy(IDENTITY);
    await forgetStock(); // signed out while the read was in flight
    answer(LIVE);
    await pending;
    expect(await savedStock(SERVER)).toBeNull();
  });

  it("an old refusal does not silence the next person's refreshes", async () => {
    let answer: (value: unknown) => void = () => undefined;
    fetchStockTags.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const pending = refreshStockQuietly(IDENTITY, { now: 1_000_000_000_000 });
    await forgetStock(); // the next person signs in
    answer({ kind: "refused", message: "No.", status: 403 });
    await pending;

    fetchStockTags.mockResolvedValue(LIVE);
    await refreshStockQuietly(IDENTITY, { now: 1_000_000_000_000 + 1 });
    expect(fetchStockTags).toHaveBeenCalledTimes(2);
  });

  it("does not offer a tag whose link was already refused", async () => {
    const { drainTagLinks } = await import("../src/tag-links");
    const api = await import("../src/api");
    vi.mocked(api.linkTagToPet).mockResolvedValue({ kind: "refused", message: "Deactivated." });
    fetchStockTags.mockResolvedValueOnce(LIVE).mockResolvedValue(OFFLINE);
    await stockWithSavedCopy(IDENTITY);
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000002" });
    await drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });

    const offline = await stockWithSavedCopy(IDENTITY);
    if (offline.kind !== "ok") throw new Error("expected the saved list");
    expect(offline.data.rows.map((t) => t.label)).toEqual(["CDO-000001"]);
  });

  it("refreshes at once when forced, as after a sync that linked a tag", async () => {
    fetchStockTags.mockResolvedValue(LIVE);
    await refreshStockQuietly(IDENTITY, { now: 1_000_000_000_000 });
    await refreshStockQuietly(IDENTITY, { now: 1_000_000_000_001, force: true });
    expect(fetchStockTags).toHaveBeenCalledTimes(2);
  });
});

describe("how old the saved list is", () => {
  it("reads in minutes, hours, then days", () => {
    const now = 1_000_000_000_000;
    expect(savedAgo(now - 30_000, now)).toBe("1 minute");
    expect(savedAgo(now - 12 * 60_000, now)).toBe("12 minutes");
    expect(savedAgo(now - 3 * 3_600_000, now)).toBe("3 hours");
    expect(savedAgo(now - 2 * 86_400_000, now)).toBe("2 days");
  });
});

describe("tags numbered on this phone offline", () => {
  const numbered = {
    id: "op-off",
    owner: { profileId: "me", baseUrl: SERVER, displayName: "Dr Santos" },
    proposedLabel: "CDO-000046",
    stage: "confirmed",
    sync: "pending",
    createdAt: 1_000_000_000_000,
  };

  it("are offered beside the saved list, marked as numbered here", async () => {
    fetchStockTags.mockResolvedValueOnce(LIVE).mockResolvedValue(OFFLINE);
    await stockWithSavedCopy(IDENTITY);
    storage.set("identipet.offlinetags.v1", JSON.stringify([numbered]));

    const offline = await stockWithSavedCopy(IDENTITY, "me");
    if (offline.kind !== "ok") throw new Error("expected the saved list");
    const row = offline.data.rows.find((t) => t.label === "CDO-000046");
    expect(row?.offlineTagId).toBe("op-off");
  });

  it("are not offered once an animal has been given one", async () => {
    fetchStockTags.mockResolvedValue(OFFLINE);
    storage.set("identipet.offlinetags.v1", JSON.stringify([numbered]));
    await enqueueTagLink({
      petClientOperationId: "op-pet",
      label: "CDO-000046",
      offlineTagId: "op-off",
    });

    const result = await stockWithSavedCopy(IDENTITY, "me");
    expect(result.kind).toBe("offline"); // nothing saved, nothing left to offer
  });
});

describe("a tag numbered here that shares an ID with a live one", () => {
  it("is offered as its own row, so choosing it cannot link the other collar", async () => {
    fetchStockTags.mockResolvedValue({
      kind: "ok",
      data: { rows: [tag("CDO-000046")] },
    });
    storage.set(
      "identipet.offlinetags.v1",
      JSON.stringify([
        {
          id: "op-clash",
          owner: { profileId: "me", baseUrl: SERVER, displayName: "Dr Santos" },
          proposedLabel: "CDO-000046",
          stage: "confirmed",
          sync: "pending",
          createdAt: 1_000_000_000_000,
        },
      ]),
    );

    const result = await stockWithSavedCopy(IDENTITY, "me");
    if (result.kind !== "ok") throw new Error("expected the live list");
    const same = result.data.rows.filter((t) => t.label === "CDO-000046");
    expect(same).toHaveLength(2);
    expect(new Set(same.map((t) => t.id)).size).toBe(2);
    expect(same.find((t) => t.offlineTagId)?.offlineTagId).toBe("op-clash");
  });
});
