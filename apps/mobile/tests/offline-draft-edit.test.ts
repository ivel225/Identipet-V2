import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  OWNER_PAYLOAD,
  applied,
  petPayload,
  syncServer,
  testCipher,
  uuid,
} from "./helpers/offline";

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));

let uuidCounter = 0;
vi.mock("expo-crypto", () => ({ randomUUID: () => uuid(++uuidCounter) }));

vi.mock("expo-file-system", () => ({
  Directory: class {},
  File: class {
    exists = false;
    delete() {}
  },
  Paths: { cache: "file://cache", info: () => ({ exists: true, isDirectory: true }) },
}));

vi.mock("expo-image-picker", () => ({}));
vi.mock("expo-image-manipulator", () => ({ ImageManipulator: {}, SaveFormat: { JPEG: "jpeg" } }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("react-native", () => ({}));

const ANA = { profileId: "ana", deployment: "https://identipet.example" };
const BASE = { baseUrl: "https://identipet.example", role: "veterinary_staff" as const };
const BARANGAY_A = "b1000000-0000-4000-8000-000000000001";
const BARANGAY_B = "b1000000-0000-4000-8000-000000000002";

type Outbox = typeof import("../src/outbox");
type LocalRecords = typeof import("../src/local-records");
type Photos = typeof import("../src/photos");
type TagLinks = typeof import("../src/tag-links");

let ob: Outbox;
let lr: LocalRecords;
let ph: Photos;
let tl: TagLinks;
let cipher = testCipher();

async function loadModules() {
  vi.resetModules();
  const vault = await import("../src/vault");
  vault.setCipher(cipher);
  const scopeMod = await import("../src/scope");
  scopeMod.setActiveScope(ANA);
  const queueOwner = await import("../src/queue-owner");
  queueOwner.setQueueOwner({
    profileId: ANA.profileId,
    baseUrl: ANA.deployment,
    displayName: "Ana Reyes",
  });
  ob = await import("../src/outbox");
  lr = await import("../src/local-records");
  ph = await import("../src/photos");
  tl = await import("../src/tag-links");
}

beforeEach(async () => {
  storage.clear();
  uuidCounter = 0;
  cipher = testCipher();
  vi.unstubAllGlobals();
  await loadModules();
});

describe("offline edit-in-place and sync handoff (Track A item 2)", () => {
  it("edits a waiting owner and pet in place, keeps edit history, and syncs one record each with the edited values", async () => {
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD, barangayId: BARANGAY_A },
    });
    const locLocalId = await ob.enqueue({
      entity: "household_location",
      ownerClientOperationId: ownerLocalId,
      payload: {
        longitude: 124.64,
        latitude: 8.48,
        accuracyM: 12,
        source: "device_gps",
        consentGiven: true,
      },
    });
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: { ...petPayload("Bantay") },
    });
    await ph.enqueuePhoto({
      petClientOperationId: petLocalId,
      fileUri: "file://cache/photo-1.jpg",
      byteLength: 1024,
    });
    await tl.enqueueTagLink({
      petClientOperationId: petLocalId,
      label: "CDO-000010",
    });

    await ob.editCapture(
      ownerLocalId,
      {
        entity: "owner_draft",
        payload: {
          ...OWNER_PAYLOAD,
          firstName: "Maria",
          contactNumber: "+63 917 000 1111",
          addressLine: "Purok 5",
          barangayId: BARANGAY_B,
        },
        location: {
          longitude: 124.65,
          latitude: 8.49,
          accuracyM: 6,
          source: "device_gps",
          consentGiven: true,
        },
      },
      { scope: ANA, role: "veterinary_staff" },
    );

    const secondOwnerEdit = await ob.editCapture(
      ownerLocalId,
      {
        entity: "owner_draft",
        payload: {
          ...OWNER_PAYLOAD,
          firstName: "Elena",
          lastName: "Santos",
          contactNumber: "+63 917 000 2222",
          addressLine: "Purok 7",
          barangayId: BARANGAY_B,
        },
        location: {
          longitude: 124.66,
          latitude: 8.5,
          accuracyM: 5,
          source: "device_gps",
          consentGiven: true,
        },
      },
      { scope: ANA, role: "veterinary_staff" },
    );

    expect(secondOwnerEdit).toMatchObject({
      kind: "updated_in_place",
      clientOperationId: ownerLocalId,
    });

    const petEdit = await ob.editCapture(
      petLocalId,
      {
        entity: "pet_draft",
        payload: {
          name: "Brownie",
          species: "cat",
          sex: "female",
          breed: "Puspin",
          color: "Calico",
          birthDate: "2024-02-01",
          distinguishingMarks: "White paw",
        },
      },
      { scope: ANA, role: "veterinary_staff" },
    );

    expect(petEdit).toMatchObject({
      kind: "updated_in_place",
      clientOperationId: petLocalId,
    });

    const snap = await ob.snapshot(ANA);
    expect(snap.items).toHaveLength(3);

    const ownerDraft = lr.findOwnerDraft(snap.items, ownerLocalId)!;
    expect(ownerDraft.localId).toBe(ownerLocalId);
    expect(ownerDraft.firstName).toBe("Elena");
    expect(ownerDraft.lastName).toBe("Santos");
    expect(ownerDraft.contactNumber).toBe("+63 917 000 2222");
    expect(ownerDraft.addressLine).toBe("Purok 7");
    expect(ownerDraft.barangayId).toBe(BARANGAY_B);
    expect(ownerDraft.location).toMatchObject({ longitude: 124.66, latitude: 8.5, accuracyM: 5 });
    expect(ownerDraft.editedAt).toBeTruthy();
    expect(ownerDraft.editHistory).toHaveLength(2);

    const petDraft = lr.findPetDraft(snap.items, petLocalId)!;
    expect(petDraft.localId).toBe(petLocalId);
    expect(petDraft.ownerLocalId).toBe(ownerLocalId);
    expect(petDraft.name).toBe("Brownie");
    expect(petDraft.species).toBe("cat");
    expect(petDraft.sex).toBe("female");
    expect(petDraft.breed).toBe("Puspin");
    expect(petDraft.color).toBe("Calico");
    expect(petDraft.birthDate).toBe("2024-02-01");
    expect(petDraft.distinguishingMarks).toBe("White paw");
    expect(petDraft.editHistory).toHaveLength(1);

    const locItem = snap.items.find((i) => i.operation.clientOperationId === locLocalId)!;
    expect((locItem.operation as { ownerClientOperationId?: string }).ownerClientOperationId).toBe(
      ownerLocalId,
    );
    expect((await ph.pendingPhotos()).map((p) => p.petClientOperationId)).toEqual([petLocalId]);
    expect((await tl.tagLinks()).map((l) => l.petClientOperationId)).toEqual([petLocalId]);

    const sentOps: {
      clientOperationId: string;
      entity: string;
      payload: Record<string, unknown>;
    }[] = [];
    const server = syncServer((op) => {
      sentOps.push(
        op as { clientOperationId: string; entity: string; payload: Record<string, unknown> },
      );
      if (op.entity === "owner_draft") return applied("server-owner-1");
      if (op.entity === "pet_draft") return applied("server-pet-1");
      return applied("server-loc-1");
    });
    vi.stubGlobal("fetch", vi.fn(server.fetchMock));

    await ob.drain({ ...BASE, scope: ANA, accessToken: "tok" });

    expect(sentOps.filter((o) => o.entity === "owner_draft")).toHaveLength(1);
    expect(sentOps.filter((o) => o.entity === "pet_draft")).toHaveLength(1);
    expect(sentOps.filter((o) => o.entity === "household_location")).toHaveLength(1);
    expect(sentOps.find((o) => o.entity === "owner_draft")?.payload).toMatchObject({
      firstName: "Elena",
      lastName: "Santos",
      barangayId: BARANGAY_B,
    });
    expect(sentOps.find((o) => o.entity === "pet_draft")?.payload).toMatchObject({
      name: "Brownie",
      species: "cat",
      breed: "Puspin",
    });
    expect((await ob.appliedEntityIds(ANA)).get(petLocalId)).toBe("server-pet-1");
  });

  it("waits for an in-flight send when editing, and queues a record change with the new server version if accepted", async () => {
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD, barangayId: BARANGAY_A },
    });

    const serverOwnerId = uuid(501);
    const gate = Promise.withResolvers<void>();
    const sentPayloads: Record<string, unknown>[] = [];
    const server = syncServer((op) => {
      sentPayloads.push((op as unknown as { payload: Record<string, unknown> }).payload);
      return applied(serverOwnerId);
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: { body: string }) => {
        await gate.promise;
        return server.fetchMock(url, init);
      }),
    );

    const draining = ob.drain({ ...BASE, scope: ANA, accessToken: "tok" });
    await new Promise((r) => setTimeout(r, 10));

    const editing = ob.editCapture(
      ownerLocalId,
      {
        entity: "owner_draft",
        payload: {
          ...OWNER_PAYLOAD,
          firstName: "UpdatedWhileSending",
          barangayId: BARANGAY_B,
        },
      },
      { scope: ANA, role: "veterinary_staff" },
    );

    await new Promise((r) => setTimeout(r, 10));
    gate.resolve();

    const [, editResult] = await Promise.all([draining, editing]);

    // In-flight request sent the original unedited payload, never mutated mid-flight.
    expect(sentPayloads[0]).toMatchObject({ firstName: "Field", barangayId: BARANGAY_A });
    expect(editResult).toMatchObject({
      kind: "queued_record_change",
      entityId: serverOwnerId,
    });

    const snap = await ob.snapshot(ANA);
    const draft = snap.items.find((i) => i.operation.clientOperationId === ownerLocalId)!;
    expect(draft.state).toBe("synced");
    expect(draft.entityId).toBe(serverOwnerId);

    const update = snap.items.find((i) => i.operation.entity === "owner_update");
    expect(update).toBeDefined();
    expect(update?.operation).toMatchObject({
      entity: "owner_update",
      ownerId: serverOwnerId,
      baseVersion: 1,
      payload: {
        firstName: "UpdatedWhileSending",
        barangayId: BARANGAY_B,
      },
    });
  });

  it("waits for an in-flight send when editing, and applies the edit to the waiting capture if the send failed", async () => {
    const existingOwnerId = uuid(55);
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      payload: { ...petPayload("Bantay"), ownerId: existingOwnerId },
    });

    const gate = Promise.withResolvers<void>();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        await gate.promise;
        throw new TypeError("Network request failed");
      }),
    );

    const draining = ob.drain({ ...BASE, scope: ANA, accessToken: "tok" });
    await new Promise((r) => setTimeout(r, 10));

    const editing = ob.editCapture(
      petLocalId,
      {
        entity: "pet_draft",
        payload: {
          name: "Bantay Edited",
          species: "dog",
          sex: "male",
          breed: "Aspin",
          color: "Tan",
          birthDate: "",
          distinguishingMarks: "",
        },
      },
      { scope: ANA, role: "veterinary_staff" },
    );

    await new Promise((r) => setTimeout(r, 10));
    gate.resolve();

    const [, editResult] = await Promise.all([draining, editing]);
    expect(editResult).toMatchObject({
      kind: "updated_in_place",
      clientOperationId: petLocalId,
    });

    const snap = await ob.snapshot(ANA);
    expect(snap.items).toHaveLength(1);
    expect(snap.items.some((i) => i.operation.entity === "pet_update")).toBe(false);
    const item = snap.items[0]!;
    expect(item.state).toBe("pending");
    expect(item.nextAttemptAt).toBe(0);
    expect(item.editedAt).toBeTruthy();
    expect(item.editHistory).toHaveLength(1);
    expect(item.operation).toMatchObject({
      entity: "pet_draft",
      payload: { name: "Bantay Edited", breed: "Aspin", color: "Tan" },
    });

    const serverPayloads: Record<string, unknown>[] = [];
    const server = syncServer((op) => {
      serverPayloads.push((op as unknown as { payload: Record<string, unknown> }).payload);
      return applied("server-pet-2");
    });
    vi.stubGlobal("fetch", vi.fn(server.fetchMock));

    await ob.drain({ ...BASE, scope: ANA, accessToken: "tok" });
    expect(serverPayloads).toHaveLength(1);
    expect(serverPayloads[0]).toMatchObject({ name: "Bantay Edited", breed: "Aspin" });
  });

  it("preserves in-place offline edits and edit history across an app restart before sync", async () => {
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD, barangayId: BARANGAY_A },
    });
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: { ...petPayload("OldName") },
    });

    await ob.editCapture(
      ownerLocalId,
      {
        entity: "owner_draft",
        payload: { ...OWNER_PAYLOAD, firstName: "PersistedOwner", barangayId: BARANGAY_B },
      },
      { scope: ANA, role: "veterinary_staff" },
    );
    await ob.editCapture(
      petLocalId,
      {
        entity: "pet_draft",
        payload: { ...petPayload("PersistedPet"), breed: "Labrador" },
      },
      { scope: ANA, role: "veterinary_staff" },
    );

    // Simulate closing and reopening the app with the same sealed vault storage.
    await loadModules();

    const snap = await ob.snapshot(ANA);
    const ownerDraft = lr.findOwnerDraft(snap.items, ownerLocalId)!;
    const petDraft = lr.findPetDraft(snap.items, petLocalId)!;
    expect(ownerDraft.firstName).toBe("PersistedOwner");
    expect(ownerDraft.barangayId).toBe(BARANGAY_B);
    expect(ownerDraft.editHistory).toHaveLength(1);
    expect(petDraft.name).toBe("PersistedPet");
    expect(petDraft.breed).toBe("Labrador");
    expect(petDraft.editHistory).toHaveLength(1);

    const synced: { entity: string; payload: Record<string, unknown> }[] = [];
    const server = syncServer((op) => {
      synced.push(op as unknown as { entity: string; payload: Record<string, unknown> });
      return applied(op.entity === "owner_draft" ? "srv-o" : "srv-p");
    });
    vi.stubGlobal("fetch", vi.fn(server.fetchMock));

    await ob.drain({ ...BASE, scope: ANA, accessToken: "tok" });
    expect(synced.find((s) => s.entity === "owner_draft")?.payload.firstName).toBe(
      "PersistedOwner",
    );
    expect(synced.find((s) => s.entity === "pet_draft")?.payload).toMatchObject({
      name: "PersistedPet",
      breed: "Labrador",
    });
  });

  it("refuses offline capture edits for Field Personnel (read-only)", async () => {
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD },
    });

    await expect(
      ob.editCapture(
        ownerLocalId,
        {
          entity: "owner_draft",
          payload: { ...OWNER_PAYLOAD, firstName: "Changed" },
        },
        { scope: ANA, role: "field_personnel", capabilities: ["view_exact_location"] },
      ),
    ).rejects.toMatchObject({ cause: "forbidden" });

    const snap = await ob.snapshot(ANA);
    expect(lr.findOwnerDraft(snap.items, ownerLocalId)?.firstName).toBe("Field");
  });

  it("computes child pet, location, photo, and tag-link counts for confirmed removal", async () => {
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD },
    });
    await ob.enqueue({
      entity: "household_location",
      ownerClientOperationId: ownerLocalId,
      payload: {
        longitude: 124.64,
        latitude: 8.48,
        accuracyM: 10,
        source: "device_gps",
        consentGiven: true,
      },
    });
    const pet1 = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: { ...petPayload("One") },
    });
    await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: { ...petPayload("Two") },
    });
    await ph.enqueuePhoto({
      petClientOperationId: pet1,
      fileUri: "file://cache/p1.jpg",
      byteLength: 512,
    });
    await tl.enqueueTagLink({
      petClientOperationId: pet1,
      label: "CDO-000011",
    });

    const snap = await ob.snapshot(ANA);
    const counts = lr.removalCountsFor(
      ownerLocalId,
      snap.items,
      await ph.pendingPhotos(),
      await tl.tagLinks(),
    );
    expect(counts).toEqual({ pets: 2, locations: 1, photos: 1, tagLinks: 1 });
    const warning = lr.describeRemovalWarning(counts, 0);
    expect(warning).toContain("2 queued pets");
    expect(warning).toContain("1 photograph");
    expect(warning).toContain("1 tag link");
  });
});
