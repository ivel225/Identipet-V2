// @vitest-environment node
import {
  OFFLINE_REGISTER_PATH,
  OFFLINE_REGISTER_RATE_LIMIT,
  offlineRegisterSnapshotSchema,
  type OfflineRegisterSnapshot,
} from "@identipet/domain";
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { viewer, backend, transport } = vi.hoisted(() => ({
  viewer: vi.fn(),
  backend: { value: "fixtures" },
  transport: vi.fn<typeof fetch>(),
}));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer: viewer }));
vi.mock("@/lib/data/source", () => ({
  get DATA_SOURCE() {
    return backend.value;
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () =>
    createClient("https://supabase.test", "fixture-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: transport },
    }),
}));

import { GET } from "@/app/api/offline-register/route";
import { loadRegisterSource } from "@/app/api/offline-register/store";
import { resetStore, store } from "@/lib/data/store";

function request(headers: HeadersInit = {}, query = "") {
  return new Request(new URL(OFFLINE_REGISTER_PATH + query, "https://identipet.test"), { headers });
}

const phone = (part?: number, snapshotId?: string, includeCreatedAt = false) => {
  const params = new URLSearchParams();
  if (part !== undefined) params.set("part", String(part));
  if (snapshotId) params.set("snapshotId", snapshotId);
  if (includeCreatedAt) params.set("includeCreatedAt", "1");
  return request({ Authorization: "Bearer fixture-token" }, params.size ? "?" + params : "");
};

beforeEach(() => {
  resetStore();
  backend.value = "fixtures";
  transport.mockReset();
  viewer.mockReset().mockResolvedValue({ active: true, profile: { id: crypto.randomUUID() } });
});

describe("offline register", () => {
  it("includes owner and pet registration dates in an opt-in snapshot", async () => {
    const { owners, pets } = store();
    const response = await GET(phone(1, undefined, true));
    expect(response.status).toBe(200);
    const snapshot = offlineRegisterSnapshotSchema.parse(await response.json());
    expect(snapshot.owners).toContainEqual(
      expect.objectContaining({ id: owners[0]!.id, createdAt: owners[0]!.createdAt }),
    );
    expect(snapshot.pets).toContainEqual(
      expect.objectContaining({ id: pets[0]!.id, createdAt: pets[0]!.createdAt }),
    );
  });

  it("keeps the old snapshot bytes and parses rows without registration dates", async () => {
    const data = store();
    const owner = data.owners[0]!;
    const pet = data.pets[0]!;
    data.owners = [owner];
    data.pets = [{ ...pet, ownerId: owner.id, birthDate: null }];
    data.tags = [];
    data.vaccinations = [];
    const body = await (await GET(phone(1))).text();
    const parsed = offlineRegisterSnapshotSchema.parse(JSON.parse(body));
    expect(body).toBe(
      JSON.stringify({
        generatedAt: parsed.generatedAt,
        complete: true,
        snapshotId: parsed.snapshotId,
        part: 1,
        parts: 1,
        owners: [
          {
            id: owner.id,
            name: owner.fullName,
            version: owner.version,
            firstName: owner.firstName,
            middleName: owner.middleName,
            lastName: owner.lastName,
            barangayId: owner.barangayId,
            barangayName: owner.barangayName,
            registrationStatus: owner.registrationStatus,
          },
        ],
        pets: [
          {
            id: pet.id,
            ownerId: owner.id,
            ownerName: owner.fullName,
            version: pet.version,
            name: pet.name,
            species: pet.species,
            sex: pet.sex,
            breed: pet.breed,
            color: pet.color,
            markings: pet.distinguishingMarks,
            age: "Unknown",
            registrationStatus: pet.registrationStatus,
            vaccination: "none",
          },
        ],
        tags: [],
        barangays: parsed.barangays,
      }),
    );
  });

  it("rejects anonymous, cookie-only and malformed credentials before reading data", async () => {
    for (const headers of [{}, { Cookie: "session=website" }, { Authorization: "Bearer" }]) {
      const response = await GET(request(headers as Record<string, string>));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthorized", complete: false });
    }
    expect(viewer).not.toHaveBeenCalled();
  });

  it.each([null, { active: false }])(
    "rejects an invalid or inactive staff session",
    async (user) => {
      viewer.mockResolvedValue(user);
      expect((await GET(phone())).status).toBe(401);
    },
  );

  it("returns beyond a browse page and exposes only the offline fields", async () => {
    const data = store();
    const originalOwner = data.owners[0]!;
    const originalPet = data.pets[0]!;
    originalOwner.contactNumber = "private-phone";
    originalOwner.email = "private-email";
    originalOwner.addressLine = "private-street";
    originalPet.photoPath = "private-photo";
    for (let i = 0; i < 30; i++) {
      data.owners.push({ ...originalOwner, id: `new-owner-${i}` });
      data.pets.push({ ...originalPet, id: `new-pet-${i}`, ownerId: `new-owner-${i}` });
    }

    const response = await GET(phone());
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store, private");
    const body = await response.text();
    const snapshot = offlineRegisterSnapshotSchema.parse(JSON.parse(body));
    expect(snapshot.complete).toBe(true);
    expect(snapshot.owners).toContainEqual(
      expect.objectContaining({ id: "new-owner-29", barangayId: originalOwner.barangayId }),
    );
    expect(snapshot.pets).toContainEqual(
      expect.objectContaining({
        id: "new-pet-29",
        ownerId: "new-owner-29",
        ownerName: originalOwner.fullName,
        version: originalPet.version,
      }),
    );
    expect(snapshot.barangays.length).toBeGreaterThan(0);
    expect(body).not.toContain("private-");
  });

  it("redacts paths to archived pets, distinguishes stock and keeps inactive tag lookups", async () => {
    const { pets, tags } = store();
    const pet = pets[0]!;
    const tag = tags[0]!;
    pet.archivedAt = "2026-11-24T01:00:00Z";
    tags.push(
      { ...tag, tokenHash: "1".repeat(64), petId: pet.id, status: "active" },
      { ...tag, tokenHash: "2".repeat(64), petId: null, status: "active" },
      { ...tag, tokenHash: "3".repeat(64), petId: pet.id, status: "revoked" },
      { ...tag, tokenHash: "4".repeat(64), petId: pets[1]!.id, status: "replaced" },
      { ...tag, tokenHash: "5".repeat(64), petId: pets[1]!.id, status: "issued" },
    );

    const snapshot = offlineRegisterSnapshotSchema.parse(await (await GET(phone())).json());
    const byDigest = new Map(snapshot.tags.map((row) => [row.tokenDigest, row]));
    expect(snapshot.pets.some((row) => row.id === pet.id)).toBe(false);
    expect(byDigest.get("1".repeat(64))).toMatchObject({ petId: null, inStorage: false });
    expect(byDigest.get("2".repeat(64))).toMatchObject({ petId: null, inStorage: true });
    expect(byDigest.get("3".repeat(64))).toMatchObject({ status: "revoked", petId: null });
    expect(byDigest.get("4".repeat(64))).toMatchObject({ status: "replaced", petId: pets[1]!.id });
    expect(byDigest.has("5".repeat(64))).toBe(false);
  });

  it("refuses an oversized response without publishing a partial register", async () => {
    store().pets[0]!.distinguishingMarks = "é".repeat(2_000_000);
    const refusal = await GET(phone(1));
    expect(refusal.status).toBe(413);
    expect(await refusal.json()).toEqual({ error: "register_too_large", complete: false });
  });

  it("returns one empty part for an empty register and rejects malformed part numbers", async () => {
    const data = store();
    data.owners.length = 0;
    data.pets.length = 0;
    data.tags.length = 0;
    const response = await GET(phone(1));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      part: 1,
      parts: 1,
      owners: [],
      pets: [],
      tags: [],
    });

    for (const query of ["?part=0", "?part=1.5", "?part=", "?part=1&part=1"]) {
      const refused = await GET(request({ Authorization: "Bearer fixture-token" }, query));
      expect(refused.status).toBe(400);
      expect(await refused.json()).toEqual({ error: "invalid_part", complete: false });
    }
  });

  it("pages 30,000 households and 50,000 pets and tags without losing or duplicating rows", async () => {
    const data = store();
    const owner = data.owners[0]!;
    const pet = data.pets[0]!;
    const tag = data.tags[0]!;
    data.owners = [];
    data.pets = [];
    data.tags = [];
    for (let i = 0; i < 30_000; i++) {
      data.owners.push({ ...owner, id: `owner-${i}` });
    }
    // Reverse input to exercise ordering independent of the backend's row order.
    data.owners.reverse();
    for (let i = 0; i < 50_000; i++) {
      data.pets.push({
        ...pet,
        id: `pet-${i}`,
        ownerId: `owner-${i % 30_000}`,
        distinguishingMarks: "ñ".repeat(150),
      });
      data.tags.push({
        ...tag,
        tokenHash: i.toString(16).padStart(64, "0"),
        petId: i === 0 ? null : `pet-${i}`,
        status: i === 1 ? "revoked" : i === 2 ? "replaced" : "active",
      });
    }

    async function read(part: number, snapshotId?: string) {
      const response = await GET(phone(part, snapshotId, true));
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(3_000_000);
      return offlineRegisterSnapshotSchema.parse(JSON.parse(body));
    }

    const first = await read(1);
    expect(first.parts).toBeGreaterThan(1);
    expect(first.owners[0]?.id).toBe("owner-0");
    expect(first.barangays.length).toBeGreaterThan(0);
    const parts: OfflineRegisterSnapshot[] = [first];
    for (let part = 2; part <= first.parts!; part++) parts.push(await read(part, first.snapshotId));

    const seenOwners = new Set<string>();
    const seenPets = new Set<string>();
    const seenTags = new Set<string>();
    for (const [i, page] of parts.entries()) {
      expect(page).toMatchObject({
        part: i + 1,
        parts: parts.length,
        generatedAt: first.generatedAt,
        snapshotId: first.snapshotId,
        complete: true,
      });
      if (i !== 0) expect(page.barangays).toEqual([]);
      expect(page.owners.every((row) => row.createdAt === owner.createdAt)).toBe(true);
      expect(page.pets.every((row) => row.createdAt === pet.createdAt)).toBe(true);
      const owners = new Set(page.owners.map((row) => row.id));
      const pets = new Set(page.pets.map((row) => row.id));
      expect(page.pets.every((row) => owners.has(row.ownerId))).toBe(true);
      const deferred = page.tags.filter((row) => row.status !== "active" || !row.petId);
      expect(deferred).toHaveLength(i === parts.length - 1 ? 3 : 0);
      expect(
        page.tags.every((row) => row.status !== "active" || !row.petId || pets.has(row.petId)),
      ).toBe(true);
      page.owners.forEach((row) => seenOwners.add(row.id));
      page.pets.forEach((row) => seenPets.add(row.id));
      page.tags.forEach((row) => seenTags.add(row.tokenDigest));
    }
    expect(seenOwners.size).toBe(30_000);
    expect(seenPets.size).toBe(50_000);
    expect(seenTags.size).toBe(50_000);
    expect(parts.reduce((sum, page) => sum + page.owners.length, 0)).toBe(seenOwners.size);
    expect(parts.reduce((sum, page) => sum + page.pets.length, 0)).toBe(seenPets.size);
    expect(parts.reduce((sum, page) => sum + page.tags.length, 0)).toBe(seenTags.size);
    expect((await GET(phone(parts.length + 1, first.snapshotId))).status).toBe(400);
    expect((await GET(phone())).status).toBe(409);
  }, 20_000);

  it("returns the unpaged legacy shape for a small register", async () => {
    const payload = await (await GET(phone())).json();
    expect(payload).not.toHaveProperty("part");
    expect(payload).not.toHaveProperty("parts");
    expect(offlineRegisterSnapshotSchema.parse(payload).complete).toBe(true);
  });

  it("enforces the per-profile hourly rate limit before reading the register", async () => {
    const invalid = request({ Authorization: "Bearer fixture-token" }, "?part=0");
    for (let i = 0; i < OFFLINE_REGISTER_RATE_LIMIT.limit; i++) {
      expect((await GET(invalid)).status).toBe(400);
    }
    const refused = await GET(phone(1));
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(0);
    expect(await refused.json()).toEqual({ error: "rate_limited", complete: false });

    viewer.mockResolvedValue({ active: true, profile: { id: crypto.randomUUID() } });
    expect((await GET(phone(1))).status).toBe(200);
  });

  it("pins every continuation to the original copy during concurrent downloads", async () => {
    const data = store();
    const original = data.owners[0]!;
    data.owners.push(
      ...Array.from({ length: 11_000 }, (_, i) => ({
        ...original,
        id: "scale-" + i.toString().padStart(5, "0"),
        fullName: "Sample ".repeat(20),
      })),
    );
    const first = offlineRegisterSnapshotSchema.parse(await (await GET(phone(1))).json());
    const continuation = await GET(phone(2, first.snapshotId));
    expect(continuation.status).toBe(200);
    const oldSecond = await continuation.text();
    data.owners.splice(0, 1);
    const newer = offlineRegisterSnapshotSchema.parse(await (await GET(phone(1))).json());
    expect(newer.snapshotId).not.toBe(first.snapshotId);
    expect(await (await GET(phone(2, first.snapshotId))).text()).toBe(oldSecond);
    const missingId = await GET(phone(2));
    expect(missingId.status).toBe(409);
    expect(await missingId.json()).toMatchObject({ error: "snapshot_required" });
    viewer.mockResolvedValue({ active: true, profile: { id: crypto.randomUUID() } });
    expect(await (await GET(phone(2, first.snapshotId))).json()).toMatchObject({
      error: "snapshot_expired",
    });
  });

  it("fetches the production source as one scalar database snapshot", async () => {
    backend.value = "supabase";
    transport.mockResolvedValue(
      Response.json({
        owners: [],
        pets: [],
        barangays: [],
        tags: [],
        vaccinations: [],
      }),
    );
    expect((await GET(phone())).status).toBe(200);
    expect(transport.mock.calls.map(([input]) => new URL(String(input)).pathname)).toEqual([
      "/rest/v1/rpc/read_offline_register_source",
    ]);
  });

  it("uses the dated RPC for opt-in without supplemental date requests", async () => {
    backend.value = "supabase";
    const data = {
      owners: [{ id: "o", createdAt: "2025-01-01T00:00:00+00:00" }],
      pets: [{ id: "p", createdAt: "2025-02-01T00:00:00+00:00" }],
      barangays: [],
      tags: [],
      vaccinations: [],
    };
    transport.mockImplementation(async (input) => {
      expect(new URL(String(input)).pathname).toBe(
        "/rest/v1/rpc/read_offline_register_source_dated",
      );
      return Response.json(data);
    });
    expect(await loadRegisterSource(true)).toEqual(data);
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it.each(["PGRST202", "42883"])(
    "falls back to batched dates only when dated RPC is missing (%s)",
    async (code) => {
      backend.value = "supabase";
      transport.mockImplementation(async (input) => {
        const path = new URL(String(input)).pathname;
        if (path.endsWith("/read_offline_register_source_dated"))
          return Response.json({ code, message: "missing function" }, { status: 404 });
        if (path.endsWith("/read_offline_register_source"))
          return Response.json({
            owners: [{ id: "o" }],
            pets: [{ id: "p" }],
            barangays: [],
            tags: [],
            vaccinations: [],
          });
        return Response.json([
          { id: path.endsWith("/owners") ? "o" : "p", created_at: "2025-01-01T00:00:00+00:00" },
        ]);
      });
      const result = await loadRegisterSource(true);
      expect(result.owners[0]?.createdAt).toBe("2025-01-01T00:00:00+00:00");
      expect(result.pets[0]?.createdAt).toBe("2025-01-01T00:00:00+00:00");
      expect(transport).toHaveBeenCalledTimes(4);
    },
  );

  it("does not hide a dated RPC permission failure as a missing function", async () => {
    backend.value = "supabase";
    transport.mockResolvedValue(
      Response.json({ code: "42501", message: "denied" }, { status: 403 }),
    );
    await expect(loadRegisterSource(true)).rejects.toThrow(
      "Offline register source is unavailable",
    );
    expect(transport).toHaveBeenCalledTimes(1);
  });

  it("adds database registration dates to existing snapshot rows only", async () => {
    const owner = store().owners[0]!;
    const pet = { ...store().pets[0]!, ownerId: owner.id };
    backend.value = "supabase";
    const ownerDate = "2025-01-02T03:04:05+00:00";
    const petDate = "2026-02-03T04:05:06.123456+00:00";
    const archived = { ...owner, id: "a0000000-0000-4000-8000-000000000001", createdAt: undefined };
    transport.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/read_offline_register_source_dated"))
        return Response.json({ code: "PGRST202" }, { status: 404 });
      switch (url.pathname) {
        case "/rest/v1/rpc/read_offline_register_source":
          return Response.json({
            owners: [{ ...owner, createdAt: undefined }, archived],
            pets: [{ ...pet, createdAt: undefined }],
            barangays: [],
            tags: [],
            vaccinations: [],
          });
        case "/rest/v1/owners":
          expect(url.searchParams.get("select")).toBe("id,created_at");
          return Response.json([{ id: owner.id, created_at: ownerDate }]);
        case "/rest/v1/pets":
          expect(url.searchParams.get("select")).toBe("id,created_at");
          return Response.json([{ id: pet.id, created_at: petDate }]);
        default:
          throw new Error("Unexpected database request");
      }
    });

    const response = await GET(phone(undefined, undefined, true));
    expect(response.status).toBe(200);
    const snapshot = offlineRegisterSnapshotSchema.parse(await response.json());
    expect(snapshot.owners).toMatchObject([
      { id: owner.id, createdAt: ownerDate },
      { id: archived.id },
    ]);
    expect(snapshot.owners[1]).not.toHaveProperty("createdAt");
    expect(snapshot.pets).toMatchObject([{ id: pet.id, createdAt: petDate }]);
  });

  it("fetches only snapshot IDs in bounded batches on a large register", async () => {
    backend.value = "supabase";
    const id = (index: number) => `a0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const date = "2025-01-02T03:04:05+00:00";
    const tableSizes = { owners: 50_000, pets: 100_000 };
    const rows = {
      owners: Array.from({ length: 161 }, (_, index) => ({ id: id(49_839 + index) })),
      pets: Array.from({ length: 321 }, (_, index) => ({ id: id(99_679 + index) })),
    };
    const requests: { table: keyof typeof rows; url: URL }[] = [];
    transport.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/read_offline_register_source_dated"))
        return Response.json({ code: "PGRST202" }, { status: 404 });
      if (url.pathname.endsWith("/rpc/read_offline_register_source")) {
        return Response.json({ ...rows, barangays: [], tags: [], vaccinations: [] });
      }
      const table = url.pathname.endsWith("/owners") ? "owners" : "pets";
      requests.push({ table, url });
      const filter = url.searchParams.get("id");
      if (filter?.startsWith("in.(")) {
        const ids = filter.slice(4, -1).split(",");
        return Response.json(ids.map((id) => ({ id, created_at: date })));
      }
      // Simulate the old cursor scan too, so we can measure its actual request count.
      const start = filter ? Number(filter.slice(-12)) + 1 : 0;
      const limit = Number(url.searchParams.get("limit"));
      return Response.json(
        Array.from({ length: Math.min(limit, tableSizes[table] - start) }, (_, index) => ({
          id: id(start + index),
          created_at: date,
        })),
      );
    });

    const result = await loadRegisterSource(true);

    expect(requests).toHaveLength(5);
    for (const table of ["owners", "pets"] as const) {
      const dates = requests.filter((request) => request.table === table);
      expect(dates).toHaveLength(table === "owners" ? 2 : 3);
      const ids = dates.flatMap(({ url }) => {
        expect(url.href.length).toBeLessThan(8_000);
        expect(url.searchParams.get("select")).toBe("id,created_at");
        expect(url.searchParams.get("archived_at")).toBe("is.null");
        const filter = url.searchParams.get("id");
        expect(filter).toMatch(/^in\.\(.+\)$/);
        const ids = filter!.slice(4, -1).split(",");
        expect(ids.length).toBeLessThanOrEqual(160);
        return ids;
      });
      expect(ids.sort()).toEqual(rows[table].map(({ id }) => id));
      expect(result[table]).toEqual(rows[table].map((row) => ({ ...row, createdAt: date })));
    }
  });

  it("keeps the snapshot usable when a supplemental date lookup fails", async () => {
    const owner = store().owners[0]!;
    const pet = { ...store().pets[0]!, ownerId: owner.id };
    backend.value = "supabase";
    const date = "2025-01-02T03:04:05+00:00";
    transport.mockImplementation(async (input) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/read_offline_register_source_dated"))
        return Response.json({ code: "PGRST202" }, { status: 404 });
      if (url.pathname.endsWith("/owners")) return Response.json({}, { status: 403 });
      if (url.pathname.endsWith("/pets")) return Response.json([{ id: pet.id, created_at: date }]);
      return Response.json({
        owners: [{ ...owner, createdAt: undefined }],
        pets: [{ ...pet, createdAt: undefined }],
        barangays: [],
        tags: [],
        vaccinations: [],
      });
    });

    const response = await GET(phone(undefined, undefined, true));
    expect(response.status).toBe(200);
    const snapshot = offlineRegisterSnapshotSchema.parse(await response.json());
    expect(snapshot.owners[0]).toMatchObject({ id: owner.id });
    expect(snapshot.owners[0]).not.toHaveProperty("createdAt");
    expect(snapshot.pets).toMatchObject([{ id: pet.id, createdAt: date }]);
  });

  it("fails safely when the database cannot materialize a source or find a continuation", async () => {
    backend.value = "supabase";
    transport.mockResolvedValueOnce(Response.json({ message: "unavailable" }, { status: 503 }));
    expect(await (await GET(phone())).json()).toMatchObject({
      error: "register_unavailable",
      complete: false,
    });
    transport.mockResolvedValueOnce(Response.json(null));
    expect(await (await GET(phone(2, crypto.randomUUID()))).json()).toMatchObject({
      error: "snapshot_expired",
      complete: false,
    });
  });

  it("splits more than 22,000 stock or inactive tags without omission", async () => {
    const data = store();
    const seed = data.tags[0]!;
    data.tags = Array.from({ length: 22_001 }, (_, i) => ({
      ...seed,
      tokenHash: i.toString(16).padStart(64, "0"),
      label: "CDO-" + i.toString().padStart(6, "0"),
      status: i % 2 === 0 ? "active" : "revoked",
      petId: null,
    }));
    const first = offlineRegisterSnapshotSchema.parse(await (await GET(phone(1))).json());
    expect(first.parts).toBeGreaterThan(1);
    const seen = new Set(first.tags.map(({ tokenDigest }) => tokenDigest));
    let rows = first.tags.length;
    for (let part = 2; part <= first.parts!; part++) {
      const response = await GET(phone(part, first.snapshotId));
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(Buffer.byteLength(body)).toBeLessThanOrEqual(3_000_000);
      const next = offlineRegisterSnapshotSchema.parse(JSON.parse(body));
      next.tags.forEach(({ tokenDigest }) => seen.add(tokenDigest));
      rows += next.tags.length;
    }
    expect(rows).toBe(data.tags.length);
    expect(seen.size).toBe(rows);
  });
});
