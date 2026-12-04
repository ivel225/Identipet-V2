import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

/**
 * Blank tags numbered on the phone with no signal.
 *
 * The code is made and saved (in the Keystore) before the chip is written; a
 * written tag is sent when the phone syncs; the server's answer decides its ID
 * — kept, or renumbered because another phone synced it first — and a
 * renumbering stays on screen until the person says they wrote the new ID on
 * the tag. A link to such a tag waits for it, and uses the ID it ended up with.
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
const secureGetOverride = vi.hoisted(() => ({
  impl: null as null | ((k: string) => Promise<string | null>),
}));
vi.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  getItemAsync: async (k: string) =>
    secureGetOverride.impl ? secureGetOverride.impl(k) : (secure.get(k) ?? null),
  deleteItemAsync: async (k: string) => void secure.delete(k),
}));
let n = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () => `op-${++n}`,
  getRandomBytes: (count: number) =>
    Uint8Array.from({ length: count }, (_, i) => (i * 17 + n) & 255),
}));

const registerOfflineTag = vi.fn();
const linkTagToPet = vi.fn();
vi.mock("../src/api", () => ({
  registerOfflineTag: (...args: unknown[]) => registerOfflineTag(...args),
  linkTagToPet: (...args: unknown[]) => linkTagToPet(...args),
}));

// The shared queues are sealed (sealed-list.ts); a transparent cipher stands in.
(await import("../src/vault")).setCipher(testCipher());

const tags = await import("../src/offline-tags");
const links = await import("../src/tag-links");

const SERVER = "https://identipet.example";
const IDENTITY = { baseUrl: SERVER, role: "veterinary_staff" as const, profileId: "me" };
const OWNER = { profileId: "me", baseUrl: SERVER, displayName: "Dr Santos" };
const kept = (label: string) => ({
  kind: "registered",
  tagId: "t1",
  label,
  renumbered: false,
  status: "active",
  message: "",
});

async function writtenTag(label: string, stage: "written" | "confirmed" = "confirmed") {
  const { id, payload } = await tags.prepareOfflineTag(label, OWNER);
  await tags.markOfflineTagWritten(id);
  if (stage === "confirmed") await tags.markOfflineTagConfirmed(id);
  return { id, payload };
}

beforeEach(() => {
  storage.clear();
  secure.clear();
  secureGetOverride.impl = null;
  n = 0;
  registerOfflineTag.mockReset();
  linkTagToPet.mockReset();
});

describe("confirming from the Scan tab", () => {
  it("confirms this account's written tag when its chip is tapped, and nothing else", async () => {
    const { id, payload } = await writtenTag("CDO-000050", "written");
    const other = await writtenTag("CDO-000051", "written");

    expect(
      await tags.confirmOfflineTagByPayload(payload, {
        profileId: "someone-else",
        baseUrl: SERVER,
      }),
    ).toBeNull();
    expect(
      await tags.confirmOfflineTagByPayload("identipet:v1:" + "0".repeat(32), OWNER),
    ).toBeNull();

    const confirmed = await tags.confirmOfflineTagByPayload(payload, OWNER);
    expect(confirmed?.proposedLabel).toBe("CDO-000050");
    expect((await tags.offlineTag(id))?.stage).toBe("confirmed");
    expect((await tags.offlineTag(other.id))?.stage).toBe("written");
    // Already confirmed: a second tap is an ordinary scan.
    expect(await tags.confirmOfflineTagByPayload(payload, OWNER)).toBeNull();
  });
});

describe("numbering offline", () => {
  it("keeps the chip code in the Keystore, not with the queue, before anything is written", async () => {
    const { id, payload } = await tags.prepareOfflineTag("CDO-000046", OWNER);

    expect(payload).toMatch(/^identipet:v1:[0-9a-f]{32}$/);
    expect(secure.get(`identipet.offlinetag.${id}`)).toBe(payload.slice("identipet:v1:".length));
    expect([...storage.values()].join("")).not.toContain(payload.slice(13));
    expect((await tags.offlineTags())[0]).toMatchObject({ stage: "prepared", sync: "pending" });
  });

  it("proposes one past the highest CDO number the phone knows", () => {
    expect(tags.nextProposedLabel(["CDO-000004", "CDO-000010", "OTHER-9"])).toBe("CDO-000011");
    expect(tags.nextProposedLabel([])).toBe("CDO-000001");
  });

  it("does not send a tag whose chip was never written", async () => {
    await tags.prepareOfflineTag("CDO-000046", OWNER);
    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag).not.toHaveBeenCalled();
  });

  it("sends a written tag, with its code, and drops the code once registered", async () => {
    registerOfflineTag.mockResolvedValue(kept("CDO-000046"));
    const { id, payload } = await writtenTag("CDO-000046");

    expect(await tags.drainOfflineTags(IDENTITY)).toBe(1);
    expect(registerOfflineTag).toHaveBeenCalledWith(
      { operationId: id, payload, proposedLabel: "CDO-000046", confirmed: true },
      IDENTITY,
    );
    expect(secure.has(`identipet.offlinetag.${id}`)).toBe(false);
    expect(await tags.offlineTags()).toEqual([]); // kept its ID: nothing left to say
  });

  it("a renumbered tag says what to write on it until acknowledged", async () => {
    registerOfflineTag.mockResolvedValue({
      kind: "registered",
      tagId: "t2",
      label: "CDO-000051",
      renumbered: true,
      status: "active",
      message: "",
    });
    const { id } = await writtenTag("CDO-000046");
    await tags.drainOfflineTags(IDENTITY);

    const [shown] = await tags.offlineTags();
    expect(shown).toMatchObject({ proposedLabel: "CDO-000046", renumbered: true });
    expect(tags.currentLabel(shown!)).toBe("CDO-000051");

    await tags.acknowledgeRenumber(id);
    expect(await tags.offlineTags()).toEqual([]);
  });

  it("stops at no connection, and tries again next time", async () => {
    registerOfflineTag.mockResolvedValue({ kind: "offline", message: "No connection." });
    await writtenTag("CDO-000046");
    await tags.drainOfflineTags(IDENTITY);

    expect((await tags.offlineTags())[0]?.sync).toBe("pending");
  });

  it("keeps trying after a passing failure, but not after a final one", async () => {
    registerOfflineTag
      .mockResolvedValueOnce({ kind: "refused", message: "Server error.", status: 500 })
      .mockResolvedValueOnce({ kind: "refused", message: "Different chip.", status: 409 });
    await writtenTag("CDO-000046");
    await writtenTag("CDO-000047");
    await tags.drainOfflineTags(IDENTITY);

    const [passing, final] = await tags.offlineTags();
    expect(passing).toMatchObject({ sync: "pending", lastError: "Server error." });
    expect(final).toMatchObject({ sync: "failed", lastError: "Different chip." });
  });

  it("says so when the code was lost, rather than sending nothing silently", async () => {
    const { id } = await writtenTag("CDO-000046");
    secure.delete(`identipet.offlinetag.${id}`);
    await tags.drainOfflineTags(IDENTITY);

    expect((await tags.offlineTags())[0]?.sync).toBe("failed");
    expect(registerOfflineTag).not.toHaveBeenCalled();
  });

  it("a corrected ID is the one sent", async () => {
    registerOfflineTag.mockResolvedValue(kept("BATCH7-0012"));
    const { id } = await writtenTag("CDO-000046");
    await tags.setOfflineTagLabel(id, "BATCH7-0012");
    await tags.drainOfflineTags(IDENTITY);

    expect(registerOfflineTag.mock.calls[0]?.[0]).toMatchObject({ proposedLabel: "BATCH7-0012" });
  });

  it("discarding drops the numbering and its code", async () => {
    const { id } = await writtenTag("CDO-000046");
    await tags.discardOfflineTag(id);

    expect(await tags.offlineTags()).toEqual([]);
    expect(secure.has(`identipet.offlinetag.${id}`)).toBe(false);
  });
});

describe("linking an animal to a tag numbered offline", () => {
  it("waits for the tag to register, then links it by permanent tagId and updates its label", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ tagId: "t2", label: "CDO-000051", message: "Linked." }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { id } = await writtenTag("CDO-000046");
      await links.enqueueTagLink({
        petClientOperationId: "op-pet",
        label: "CDO-000046",
        offlineTagId: id,
      });

      // Not registered yet: the link waits.
      await links.drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });
      expect(fetchMock).not.toHaveBeenCalled();

      // Registered, and renumbered because another phone had CDO-000046.
      registerOfflineTag.mockResolvedValue({
        kind: "registered",
        tagId: "t2",
        label: "CDO-000051",
        renumbered: true,
        status: "active",
        message: "",
      });
      await tags.drainOfflineTags(IDENTITY);
      await links.drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });

      expect(linkTagToPet).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledWith(
        "https://identipet.example/api/tags/t2/link",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ petId: "pet-1" }),
        }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("stores permanent tagId on registration and links by tagId instead of label (surviving label rename/reuse)", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ tagId: "tag-uuid-A", label: "CDO-000099", message: "Linked." }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { id } = await writtenTag("CDO-000046");
      await links.enqueueTagLink({
        petClientOperationId: "op-pet",
        label: "CDO-000046",
        offlineTagId: id,
      });

      registerOfflineTag.mockResolvedValue({
        kind: "registered",
        tagId: "tag-uuid-A",
        label: "CDO-000046",
        renumbered: false,
        status: "active",
        message: "",
      });
      await tags.drainOfflineTags(IDENTITY);
      expect((await tags.offlineTag(id)) as { tagId?: string }).toMatchObject({
        tagId: "tag-uuid-A",
      });

      await links.drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });
      expect(linkTagToPet).not.toHaveBeenCalled();
      expect(fetchMock).toHaveBeenCalledWith(
        "https://identipet.example/api/tags/tag-uuid-A/link",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ petId: "pet-1" }),
        }),
      );
      expect(await links.tagLinks()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails the link, with a reason, when the tag could not be registered", async () => {
    registerOfflineTag.mockResolvedValue({ kind: "refused", message: "No.", status: 409 });
    const { id } = await writtenTag("CDO-000046");
    await links.enqueueTagLink({
      petClientOperationId: "op-pet",
      label: "CDO-000046",
      offlineTagId: id,
    });
    await tags.drainOfflineTags(IDENTITY);
    await links.drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });

    expect(linkTagToPet).not.toHaveBeenCalled();
    expect((await links.tagLinks())[0]).toMatchObject({ status: "failed" });
  });
});

describe("faults found in review", () => {
  it("does not send another account's numbering, on a shared phone", async () => {
    await tags.prepareOfflineTag("CDO-000046", { ...OWNER, profileId: "someone-else" });
    const [tag] = await tags.offlineTags();
    await tags.markOfflineTagWritten(tag!.id);

    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag).not.toHaveBeenCalled();
  });

  it("sends a tag whose write was interrupted, as unconfirmed, rather than stranding it", async () => {
    registerOfflineTag.mockResolvedValue({ ...kept("CDO-000046"), status: "issued" });
    const { id } = await tags.prepareOfflineTag("CDO-000046", OWNER);
    await tags.markOfflineTagWriting(id); // the app died here, mid-write

    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag.mock.calls[0]?.[0]).toMatchObject({ confirmed: false });
  });

  it("a cancelled write goes back to not written, and is not sent", async () => {
    const { id } = await tags.prepareOfflineTag("CDO-000046", OWNER);
    await tags.markOfflineTagWriting(id);
    await tags.markOfflineTagNotWritten(id);

    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag).not.toHaveBeenCalled();
  });

  it("a read-back after an unconfirmed sync is sent later, and the code kept until then", async () => {
    registerOfflineTag
      .mockResolvedValueOnce({ ...kept("CDO-000046"), status: "issued" })
      .mockResolvedValueOnce({ ...kept("CDO-000046"), status: "active" });
    const { id } = await writtenTag("CDO-000046", "written");

    await tags.drainOfflineTags(IDENTITY); // registered, unconfirmed
    expect(secure.has(`identipet.offlinetag.${id}`)).toBe(true);

    await tags.markOfflineTagConfirmed(id);
    await tags.drainOfflineTags(IDENTITY); // the read-back
    expect(registerOfflineTag.mock.calls[1]?.[0]).toMatchObject({
      operationId: id,
      confirmed: true,
    });
    expect(secure.has(`identipet.offlinetag.${id}`)).toBe(false);
  });

  it("two syncs at once send each tag once", async () => {
    let answer: (value: unknown) => void = () => undefined;
    registerOfflineTag.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await writtenTag("CDO-000046");

    const first = tags.drainOfflineTags(IDENTITY);
    const second = tags.drainOfflineTags(IDENTITY);
    await new Promise((r) => setTimeout(r, 0));
    answer(kept("CDO-000046"));
    await Promise.all([first, second]);

    expect(registerOfflineTag).toHaveBeenCalledTimes(1);
    expect(await tags.offlineTags()).toEqual([]);
  });

  it("will not discard a tag while it is being sent", async () => {
    let answer: (value: unknown) => void = () => undefined;
    registerOfflineTag.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { id } = await writtenTag("CDO-000046");

    const sending = tags.drainOfflineTags(IDENTITY);
    await new Promise((r) => setTimeout(r, 0));
    expect(await tags.discardOfflineTag(id)).toBe(false);

    answer({ ...kept("CDO-000051"), renumbered: true });
    await sending;
    expect((await tags.offlineTags())[0]).toMatchObject({ renumbered: true, label: "CDO-000051" });
  });

  it("keeps trying after a 503 from a database that could not be reached", async () => {
    registerOfflineTag.mockResolvedValue({ kind: "refused", message: "Try again.", status: 503 });
    await writtenTag("CDO-000046");
    await tags.drainOfflineTags(IDENTITY);

    expect((await tags.offlineTags())[0]?.sync).toBe("pending");
  });

  it("marks an offline-numbered tag as failed on HTTP 403 and does not retry it", async () => {
    registerOfflineTag.mockResolvedValue({
      kind: "refused",
      message: "You do not have permission to register owners or pets.",
      status: 403,
    });
    await writtenTag("CDO-000046");
    await tags.drainOfflineTags(IDENTITY);

    const stored = await tags.offlineTags();
    expect(stored[0]).toMatchObject({
      sync: "failed",
      lastError: "You do not have permission to register owners or pets.",
    });

    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag).toHaveBeenCalledTimes(1);
  });

  it("keeps retrying an offline-numbered tag on HTTP 401 so re-authentication can flush it", async () => {
    registerOfflineTag.mockResolvedValue({
      kind: "refused",
      message: "Sign in again to send this.",
      status: 401,
    });
    await writtenTag("CDO-000047");
    await tags.drainOfflineTags(IDENTITY);

    expect((await tags.offlineTags())[0]?.sync).toBe("pending");
  });
});

it("does not register a live NFC attempt before the phone knows whether it wrote", async () => {
  const { id } = await tags.prepareOfflineTag("CDO-000046", OWNER);
  const allowSync = tags.holdOfflineTagWrite(id);
  await tags.markOfflineTagWriting(id);

  try {
    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag).not.toHaveBeenCalled();
    expect(await tags.discardOfflineTag(id)).toBe(false);
    expect(secure.has(`identipet.offlinetag.${id}`)).toBe(true);
    await tags.markOfflineTagNotWritten(id);
  } finally {
    allowSync();
  }
  expect(await tags.discardOfflineTag(id)).toBe(true);
  expect(secure.has(`identipet.offlinetag.${id}`)).toBe(false);

  await tags.drainOfflineTags(IDENTITY);
  expect(registerOfflineTag).not.toHaveBeenCalled();
});

it("waits for activation before draining a prequeued link and sends it only once", async () => {
  const fetchMock = vi.fn(async () =>
    Response.json({ tagId: "t1", label: "CDO-000046", message: "Linked." }),
  );
  vi.stubGlobal("fetch", fetchMock);
  try {
    const { id } = await writtenTag("CDO-000046", "written");
    const selection = { petClientOperationId: "op-pet", label: "CDO-000046", offlineTagId: id };
    await links.enqueueTagLink(selection);
    await links.enqueueTagLink(selection);
    registerOfflineTag
      .mockResolvedValueOnce({ ...kept("CDO-000046"), status: "issued" })
      .mockResolvedValueOnce(kept("CDO-000046"));
    const options = { ...IDENTITY, resolvePetId: () => "pet-1" };

    await tags.drainOfflineTags(IDENTITY);
    await links.drainTagLinks(options);
    expect(fetchMock).not.toHaveBeenCalled();

    await tags.markOfflineTagConfirmed(id);
    await tags.drainOfflineTags(IDENTITY);
    await links.drainTagLinks(options);
    await links.drainTagLinks(options);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://identipet.example/api/tags/t1/link",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ petId: "pet-1" }),
      }),
    );
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("tag storage visibility & recovery fixes", () => {
  it("keeps an interrupted tag synced as issued visible in offlineTags until read-back activates it", async () => {
    registerOfflineTag
      .mockResolvedValueOnce({ ...kept("CDO-000046"), status: "issued" })
      .mockResolvedValueOnce({ ...kept("CDO-000046"), status: "active" });

    const { id } = await tags.prepareOfflineTag("CDO-000046", OWNER);
    await tags.markOfflineTagWriting(id);
    await tags.drainOfflineTags(IDENTITY);

    const visible = await tags.offlineTags();
    expect(visible).toHaveLength(1);
    expect(visible[0]).toMatchObject({ id, sync: "registered", serverStatus: "issued" });

    await tags.markOfflineTagConfirmed(id);
    await tags.drainOfflineTags(IDENTITY);
    expect(await tags.offlineTags()).toEqual([]);
  });

  it("exposes confirmed and unconfirmed local stock tags via localStockTags while excluding linked and prepared tags", async () => {
    const prep = await tags.prepareOfflineTag("CDO-000070", OWNER);
    const writing = await tags.prepareOfflineTag("CDO-000071", OWNER);
    await tags.markOfflineTagWriting(writing.id);
    const written = await writtenTag("CDO-000072", "written");
    const confirmed = await writtenTag("CDO-000073", "confirmed");
    const linked = await writtenTag("CDO-000074", "confirmed");

    const excludeIds = new Set([linked.id]);
    const confirmedOnly = await (tags as unknown as { localStockTags: Function }).localStockTags(
      OWNER,
      { excludeIds },
    );
    expect(confirmedOnly.map((t: { proposedLabel: string }) => t.proposedLabel)).toEqual([
      "CDO-000073",
    ]);

    const withUnconfirmed = await (tags as unknown as { localStockTags: Function }).localStockTags(
      OWNER,
      { includeUnconfirmed: true, excludeIds },
    );
    expect(withUnconfirmed.map((t: { id: string }) => t.id)).toEqual([
      writing.id,
      written.id,
      confirmed.id,
    ]);
    expect(withUnconfirmed.some((t: { id: string }) => t.id === prep.id)).toBe(false);
  });

  it("retries after a temporary SecureStore read error instead of permanently failing the tag", async () => {
    const { id } = await writtenTag("CDO-000046");
    secureGetOverride.impl = async () => {
      throw new Error("Keystore temporarily locked");
    };

    await tags.drainOfflineTags(IDENTITY);
    expect(registerOfflineTag).not.toHaveBeenCalled();
    expect((await tags.offlineTags())[0]).toMatchObject({
      id,
      sync: "pending",
      lastError: expect.stringContaining("try again"),
    });

    secureGetOverride.impl = null;
    registerOfflineTag.mockResolvedValueOnce(kept("CDO-000046"));
    expect(await tags.drainOfflineTags(IDENTITY)).toBe(1);
    expect(registerOfflineTag).toHaveBeenCalledTimes(1);
    expect(await tags.offlineTags()).toEqual([]);
  });
});
