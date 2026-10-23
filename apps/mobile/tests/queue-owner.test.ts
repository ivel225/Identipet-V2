import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Queued captures belong to whoever queued them.
 *
 * On a phone shared between officers, everything queued used to be sent with
 * the credentials of whoever was signed in when it synced. Each item now
 * remembers its owner and server and is only sent while that person is signed
 * in there; items queued before owners were recorded are sent as before.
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
vi.mock("expo-crypto", () => ({ randomUUID: () => `op-${++n}` }));

const { setQueueOwner, sendableBy } = await import("../src/queue-owner");
const { drain, enqueue, snapshot, purge, discard } = await import("../src/outbox");

const SERVER = "https://identipet.example";
const ANA = { profileId: "ana", baseUrl: SERVER, displayName: "Ana Reyes" };
const LITO = { profileId: "lito", baseUrl: SERVER, displayName: "Dr Santos" };

const capture = () =>
  ({
    entity: "owner_draft",
    payload: {
      firstName: "Field",
      middleName: "",
      lastName: "Capture",
      contactNumber: "",
      email: "",
      addressLine: "",
      barangayId: "",
    },
  }) as const;

function applyAll() {
  const fetchMock = vi.fn(async (_url: string, init: { body: string }) => {
    const ops = JSON.parse(init.body).operations as { clientOperationId: string }[];
    return {
      ok: true,
      status: 200,
      json: async () => ({
        outcomes: ops.map((o) => ({
          clientOperationId: o.clientOperationId,
          status: "applied",
          entityId: `s-${o.clientOperationId}`,
        })),
      }),
      headers: { get: () => null },
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const sentIds = (fetchMock: ReturnType<typeof applyAll>) =>
  fetchMock.mock.calls.flatMap((call) =>
    (JSON.parse(call[1].body).operations as { clientOperationId: string }[]).map(
      (o) => o.clientOperationId,
    ),
  );

beforeEach(async () => {
  storage.clear();
  n = 0;
  await purge();
  setQueueOwner(null);
  vi.restoreAllMocks();
});

describe("who a queued capture belongs to", () => {
  it("is stamped with whoever is signed in when it is queued", async () => {
    setQueueOwner(ANA);
    await enqueue(capture());
    expect((await snapshot()).items[0]?.owner).toEqual(ANA);
  });

  it("is sent only while its owner is signed in", async () => {
    setQueueOwner(ANA);
    await enqueue(capture()); // op-1, Ana's
    setQueueOwner(LITO);
    await enqueue(capture()); // op-2, Dr Santos's

    const fetchMock = applyAll();
    await drain({ baseUrl: SERVER, role: "veterinary_staff", profileId: "lito" });

    expect(sentIds(fetchMock)).toEqual(["op-2"]);
    const ana = (await snapshot()).items.find((i) => i.operation.clientOperationId === "op-1");
    expect(ana?.status).toBe("pending"); // waits for Ana
  });

  it("is not sent to a different server, even by its owner", () => {
    expect(sendableBy(ANA, { profileId: "ana", baseUrl: "https://other.example" })).toBe(false);
    expect(sendableBy(ANA, { profileId: "ana", baseUrl: SERVER })).toBe(true);
  });

  it("an item queued before owners were recorded is sent by whoever is signed in", async () => {
    await enqueue(capture()); // nobody signed in: no owner
    const fetchMock = applyAll();
    await drain({ baseUrl: SERVER, role: "veterinary_staff", profileId: "lito" });
    expect(sentIds(fetchMock)).toEqual(["op-1"]);
  });
});

describe("faults found in review", () => {
  const petFor = (household: string) =>
    ({
      entity: "pet_draft",
      ownerClientOperationId: household,
      payload: {
        name: "Bantay",
        species: "dog",
        breed: "",
        sex: "male",
        color: "",
        birthDate: "",
        distinguishingMarks: "",
      },
    }) as never;

  it("takes the owner at the moment of queueing, not when the write lands", async () => {
    setQueueOwner(ANA);
    const queued = enqueue(capture());
    setQueueOwner(LITO); // somebody else signs in before the write finishes
    await queued;
    expect((await snapshot()).items[0]?.owner).toEqual(ANA);
  });

  it("holds back a capture whose household is another account's unsent capture", async () => {
    setQueueOwner(ANA);
    const household = await enqueue(capture()); // op-1, Ana's household
    setQueueOwner(LITO);
    await enqueue(petFor(household)); // op-2, Dr Santos's pet in Ana's household

    const fetchMock = applyAll();
    await drain({ baseUrl: SERVER, role: "veterinary_staff", profileId: "lito" });
    expect(fetchMock).not.toHaveBeenCalled(); // waits; sent ahead it would be rejected for good
  });

  it("will not discard a household when another account's capture depends on it", async () => {
    setQueueOwner(ANA);
    const household = await enqueue(capture());
    setQueueOwner(LITO);
    await enqueue(petFor(household));

    setQueueOwner(ANA); // Ana, back on the phone, discards her household
    const result = await discard(household);
    expect(result).toEqual({ kind: "others_depend", owner: "Dr Santos" });
    expect((await snapshot()).items).toHaveLength(2);
  });

  it("an ownerless household cannot take another account's capture with it either", async () => {
    const household = await enqueue(capture()); // queued before owners were recorded
    setQueueOwner(LITO);
    await enqueue(petFor(household));

    setQueueOwner(ANA);
    expect(await discard(household)).toEqual({ kind: "others_depend", owner: "Dr Santos" });
  });
});
