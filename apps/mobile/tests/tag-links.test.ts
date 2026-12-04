import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

/**
 * Collar tags chosen while registering an animal on the phone.
 *
 * The animal is queued, so its tag link waits for the animal's server id —
 * linking against an id that does not exist yet would only fail. A refusal is
 * final (a tag linked elsewhere will not become linkable by asking again), and
 * discarding the animal's capture takes its link with it.
 */

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
let n = 0;
const secure = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  getItemAsync: async (k: string) => secure.get(k) ?? null,
  deleteItemAsync: async (k: string) => void secure.delete(k),
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => `link-${++n}` }));

const linkTagToPet = vi.fn();
vi.mock("../src/api", () => ({ linkTagToPet: (...args: unknown[]) => linkTagToPet(...args) }));

// The shared queues are sealed (sealed-list.ts); a transparent cipher stands in.
(await import("../src/vault")).setCipher(testCipher());

const { enqueueTagLink, tagLinks, drainTagLinks, discardTagLinksFor } =
  await import("../src/tag-links");

const IDENTITY = { baseUrl: "http://localhost:3000", role: "veterinary_staff" as const };

beforeEach(() => {
  storage.clear();
  n = 0;
  linkTagToPet.mockReset();
});

describe("tag links", () => {
  it("waits while the animal has no server id", async () => {
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000007" });
    await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined });

    expect(linkTagToPet).not.toHaveBeenCalled();
    expect((await tagLinks())[0]?.status).toBe("pending");
  });

  it("links once the animal exists, then forgets the link", async () => {
    linkTagToPet.mockResolvedValue({ kind: "linked", label: "CDO-000007", message: "Linked." });
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000007" });

    await drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });

    expect(linkTagToPet).toHaveBeenCalledWith("pet-1", "CDO-000007", expect.anything());
    expect(await tagLinks()).toEqual([]);
  });

  it("keeps a refusal, with its reason, and does not ask again", async () => {
    linkTagToPet.mockResolvedValue({ kind: "refused", message: "That tag is already linked." });
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000007" });

    await drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });
    await drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });

    expect(linkTagToPet).toHaveBeenCalledTimes(1);
    expect(await tagLinks()).toMatchObject([
      { status: "failed", lastError: "That tag is already linked." },
    ]);
  });

  it("stays pending when there is no signal", async () => {
    linkTagToPet.mockResolvedValue({ kind: "offline", message: "No signal." });
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000007" });

    await drainTagLinks({ ...IDENTITY, resolvePetId: () => "pet-1" });

    expect((await tagLinks())[0]?.status).toBe("pending");
  });

  it("goes with its animal when that capture is discarded", async () => {
    await enqueueTagLink({ petClientOperationId: "op-pet", label: "CDO-000007" });
    await enqueueTagLink({ petClientOperationId: "op-other", label: "CDO-000008" });

    await discardTagLinksFor(["op-pet"]);

    expect((await tagLinks()).map((l) => l.label)).toEqual(["CDO-000008"]);
  });
});

describe("linking an animal already in the register, queued offline", () => {
  const OPTIONS = {
    baseUrl: "https://identipet.example",
    role: "veterinary_staff" as const,
    accessToken: "t",
    resolvePetId: () => undefined,
  };

  it("is made with the animal's server id once there is a signal", async () => {
    const { enqueueTagLink, drainTagLinks, tagLinks } = await import("../src/tag-links");
    await enqueueTagLink({ petId: "pet-existing", petName: "Bantay", label: "CDO-000123" });
    linkTagToPet.mockResolvedValue({ kind: "linked", label: "CDO-000123", message: "Linked." });
    await drainTagLinks(OPTIONS);
    expect(linkTagToPet).toHaveBeenCalledWith("pet-existing", "CDO-000123", expect.anything());
    expect(await tagLinks()).toEqual([]);
  });

  it("keeps the server's refusal, with its reason, when the animal was tagged meanwhile", async () => {
    const { enqueueTagLink, drainTagLinks, tagLinks } = await import("../src/tag-links");
    await enqueueTagLink({ petId: "pet-tagged", label: "CDO-000124" });
    linkTagToPet.mockResolvedValue({
      kind: "refused",
      message: "This animal already has a live tag.",
    });
    await drainTagLinks(OPTIONS);
    const [link] = await tagLinks();
    expect(link?.status).toBe("failed");
    expect(link?.lastError).toMatch(/already has a live tag/);
  });

  it("waits, untouched, while there is no signal", async () => {
    const { enqueueTagLink, drainTagLinks, tagLinks } = await import("../src/tag-links");
    await enqueueTagLink({ petId: "pet-wait", label: "CDO-000125" });
    linkTagToPet.mockResolvedValue({ kind: "offline", message: "No signal." });
    await drainTagLinks(OPTIONS);
    expect((await tagLinks())[0]?.status).toBe("pending");
  });
});

describe("a corrected animal's tag link (review fix)", () => {
  it("follows the correction", async () => {
    const { enqueueTagLink, retargetTagLinksFor, tagLinks } = await import("../src/tag-links");
    await enqueueTagLink({ petClientOperationId: "pet-old", label: "CDO-000200" });
    await retargetTagLinksFor("pet-old", "pet-new");
    expect((await tagLinks())[0]?.petClientOperationId).toBe("pet-new");
  });
});

describe("retrying transient tag-link failures with back-off (audit item 5)", () => {
  it.each([401, 429, 500, 503])(
    "keeps a %i response pending, backs off, and links once the server recovers",
    async (status) => {
      await enqueueTagLink({ petId: "pet-retry", label: "CDO-000300" });

      linkTagToPet.mockResolvedValueOnce({
        kind: "refused",
        status,
        message: `Temporary HTTP ${status}`,
      });
      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 1_000 });

      const [afterFirst] = await tagLinks();
      expect(afterFirst).toMatchObject({
        status: "pending",
        attempts: 1,
        nextAttemptAt: 3_000,
      });

      // Before back-off expires: skipped without spending another request.
      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 2_500 });
      expect(linkTagToPet).toHaveBeenCalledTimes(1);

      // Once back-off expires: retried and completed.
      linkTagToPet.mockResolvedValueOnce({
        kind: "linked",
        label: "CDO-000300",
        message: "Linked.",
      });
      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 3_000 });
      expect(linkTagToPet).toHaveBeenCalledTimes(2);
      expect(await tagLinks()).toEqual([]);
    },
  );

  it.each([400, 403, 404, 409, 422])(
    "treats validation and permission refusal %i as final",
    async (status) => {
      await enqueueTagLink({ petId: `pet-${status}`, label: "CDO-000301" });
      linkTagToPet.mockResolvedValueOnce({
        kind: "refused",
        status,
        message: "Permanent refusal.",
      });
      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 1_000 });
      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 999_000 });

      expect(linkTagToPet).toHaveBeenCalledTimes(1);
      expect((await tagLinks())[0]?.status).toBe("failed");
    },
  );
});

describe("linking by permanent tagId with idempotent retry", () => {
  it("links directly by permanent tagId when queued with tagId and succeeds on retry", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ message: "Temporary outage" }, { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          tagId: "tag-uuid-9",
          label: "CDO-000900",
          message: "Tag CDO-000900 linked.",
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    try {
      await enqueueTagLink({
        petId: "pet-1",
        label: "CDO-000500",
        tagId: "tag-uuid-9",
      } as Parameters<typeof enqueueTagLink>[0]);

      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 1_000 });
      expect(linkTagToPet).not.toHaveBeenCalled();
      expect((await tagLinks())[0]).toMatchObject({ status: "pending", attempts: 1 });

      await drainTagLinks({ ...IDENTITY, resolvePetId: () => undefined, now: 3_000 });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[0]).toBe("http://localhost:3000/api/tags/tag-uuid-9/link");
      expect(await tagLinks()).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("exposing waiting state and linked offline tag ids", () => {
  it("reports linkedOfflineTagIds and waiting_tag_scan_back for an interrupted issued tag", async () => {
    const tlModule = (await import("../src/tag-links")) as unknown as {
      linkedOfflineTagIds: () => Promise<Set<string>>;
      tagLinkWaitingState: (
        link: { status: "pending" | "failed" | "done" },
        tag?: { sync: string; serverStatus?: string },
      ) => string;
      enqueueTagLink: typeof enqueueTagLink;
      tagLinks: typeof tagLinks;
    };
    await tlModule.enqueueTagLink({
      petId: "pet-1",
      label: "CDO-000510",
      offlineTagId: "off-issued-1",
    });

    const ids = await tlModule.linkedOfflineTagIds();
    expect(ids.has("off-issued-1")).toBe(true);

    const [link] = await tlModule.tagLinks();
    expect(tlModule.tagLinkWaitingState(link!, { sync: "pending" })).toBe("waiting_tag_sync");
    expect(
      tlModule.tagLinkWaitingState(link!, { sync: "registered", serverStatus: "issued" }),
    ).toBe("waiting_tag_scan_back");
    expect(
      tlModule.tagLinkWaitingState(link!, { sync: "registered", serverStatus: "active" }),
    ).toBe("ready");
  });
});
