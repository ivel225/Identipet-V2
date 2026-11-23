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
