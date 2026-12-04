// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PAGE_SIZE } from "@identipet/domain";
import type { DeviceBrowsePage, DeviceOwnerSummary, DevicePetSummary } from "@identipet/domain";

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
    createClient("https://supabase.test", "synthetic-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: transport },
    }),
}));

import { GET as ownerDetail } from "@/app/api/owners/[id]/route";
import { GET as petDetail } from "@/app/api/pets/[id]/route";
import { GET as owners } from "@/app/api/owners/search/route";
import { GET as pets } from "@/app/api/pets/list/route";
import { BARANGAYS } from "@/lib/data/fixtures";
import { resetStore, store } from "@/lib/data/store";

const [carmen, lapasan] = BARANGAYS;
const archivedAt = "2026-11-22T00:00:00Z";

function request(query: string) {
  return new NextRequest("https://identipet.test/?" + query);
}

async function browse<T>(route: typeof owners, query: string): Promise<DeviceBrowsePage<T>> {
  const response = await route(request(query));
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store, private");
  return response.json();
}

beforeEach(() => {
  resetStore();
  backend.value = "fixtures";
  viewer.mockReset().mockResolvedValue({ active: true });
  transport.mockReset();
});

describe("device record details", () => {
  it("returns registration dates for the household and each of its animals", async () => {
    const pet = store().pets[0]!;
    const owner = store().owners.find(({ id }) => id === pet.ownerId)!;
    owner.createdAt = "2024-01-01T00:00:00.000Z";
    pet.createdAt = "2025-01-01T00:00:00.000Z";

    const response = await ownerDetail(request(""), { params: Promise.resolve({ id: owner.id }) });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ id: owner.id, createdAt: owner.createdAt });
    expect(body.pets).toContainEqual(
      expect.objectContaining({ id: pet.id, createdAt: pet.createdAt }),
    );
  });

  it("returns the animal's registration date when opening its record", async () => {
    const pet = store().pets[0]!;
    const response = await petDetail(request(""), { params: Promise.resolve({ id: pet.id }) });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: pet.id, createdAt: pet.createdAt });
  });
});

describe("device list query", () => {
  it.each([owners, pets])("rejects an invalid barangay or an unsafe page number", async (route) => {
    for (const query of ["barangay=not-a-uuid", "barangay=", "page=9007199254740992"]) {
      const response = await route(request(query));
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "invalid_query" });
    }
    expect((await route(request("page=201"))).status).toBe(200);
  });

  it.each([owners, pets])("requires an active viewer for filtered lists", async (route) => {
    for (const session of [null, { active: false }]) {
      viewer.mockResolvedValue(session);
      expect((await route(request("barangay=" + carmen!.id))).status).toBe(401);
    }
  });

  it("returns an empty page for a valid region without records", async () => {
    const query = "barangay=ffffffff-ffff-4fff-8fff-ffffffffffff";
    for (const route of [owners, pets]) {
      expect(await browse(route, query)).toEqual({ rows: [], total: 0, page: 1, pageCount: 1 });
    }
  });
});

describe("fixture barangay lists", () => {
  it("combines owner search with the barangay filter and excludes archived households", async () => {
    const matching = store().owners.filter(
      (owner) => owner.barangayId === carmen!.id && owner.lastName === "Aquino",
    );
    matching[0]!.archivedAt = archivedAt;
    const result = await browse<DeviceOwnerSummary>(
      owners,
      "q=Aquino&barangay=" + carmen!.id.toUpperCase(),
    );
    expect(result.total).toBe(1);
    expect(result.rows).toMatchObject([
      { id: matching[1]!.id, barangayId: carmen!.id, barangayName: carmen!.name },
    ]);
  });

  it("filters by each pet's live owner and keeps the species filter", async () => {
    const [bantay, , rocky, luna] = store().pets;
    rocky!.archivedAt = archivedAt;
    const archivedOwner = { ...store().owners[1]!, id: "archived-household", archivedAt };
    store().owners.push(archivedOwner);
    store().pets.push({ ...luna!, id: "pet-of-archived-household", ownerId: archivedOwner.id });

    const result = await browse<DevicePetSummary>(pets, "species=dog&barangay=" + lapasan!.id);
    expect(result.total).toBe(1);
    expect(result.rows).toMatchObject([{ id: luna!.id, ownerId: luna!.ownerId }]);

    const unfiltered = await browse<DevicePetSummary>(pets, "species=dog");
    expect(unfiltered.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: bantay!.id, ownerId: bantay!.ownerId }),
      ]),
    );
  });

  it("filters before counting and slicing pages of the shared size (20)", async () => {
    const [owner] = store().owners;
    const [pet] = store().pets;
    store().owners = Array.from({ length: 27 }, (_, index) => ({
      ...owner!,
      id: "owner-" + index,
      fullName: "Household " + String(index).padStart(2, "0"),
      barangayId: index === 0 ? lapasan!.id : carmen!.id,
      barangayName: index === 0 ? lapasan!.name : carmen!.name,
    }));
    store().pets = store().owners.map((household, index) => ({
      ...pet!,
      id: "pet-" + index,
      ownerId: household.id,
      name: "Pet " + String(index).padStart(2, "0"),
    }));

    for (const route of [owners, pets]) {
      const pageOne = await browse(route, "barangay=" + carmen!.id);
      expect(pageOne).toMatchObject({ total: 26, page: 1, pageCount: 2 });
      expect(pageOne.rows).toHaveLength(DEFAULT_PAGE_SIZE);
      const pageTwo = await browse(route, "barangay=" + carmen!.id + "&page=2");
      expect(pageTwo).toMatchObject({ total: 26, page: 2, pageCount: 2 });
      expect(pageTwo.rows).toHaveLength(26 - DEFAULT_PAGE_SIZE);
    }
  });
});

describe("Supabase barangay lists", () => {
  it.each([
    { route: owners, table: "owners", filter: "barangay_id" },
    { route: pets, table: "pets", filter: "owners.barangay_id" },
  ])(
    "sends the same filter on the $table count and row requests",
    async ({ route, table, filter }) => {
      backend.value = "supabase";
      const owner = {
        id: "owner-26",
        full_name: "Household 26",
        barangay_id: carmen!.id,
        barangays: { name: carmen!.name },
        archived_at: null,
      };
      const pet = {
        id: "pet-26",
        owner_id: owner.id,
        name: "Pet 26",
        species: "dog",
        birth_date: null,
      };
      transport.mockImplementation(async (input, init) => {
        const path = new URL(String(input)).pathname;
        if (init?.method === "HEAD") {
          return new Response(null, { headers: { "Content-Range": "*/26" } });
        }
        if (path.endsWith("/pets")) return Response.json([pet]);
        if (path.endsWith("/owners")) return Response.json([owner]);
        if (path.endsWith("/vaccination_records")) return Response.json([]);
        throw new Error("Unexpected test request " + path);
      });

      const result = await browse(route, "barangay=" + carmen!.id + "&page=2");
      expect(result).toMatchObject({
        total: 26,
        page: 2,
        pageCount: 2,
        rows:
          table === "owners"
            ? [{ id: owner.id, barangayId: carmen!.id, barangayName: carmen!.name }]
            : [{ id: pet.id, ownerId: owner.id }],
      });
      const [countUrl, countInit] = transport.mock.calls[0]!;
      const [pageUrl, pageInit] = transport.mock.calls[1]!;
      expect(countInit?.method).toBe("HEAD");
      expect(pageInit?.method).toBe("GET");
      for (const callUrl of [countUrl, pageUrl]) {
        const url = new URL(String(callUrl));
        expect(url.pathname).toBe("/rest/v1/" + table);
        expect(url.searchParams.get(filter)).toBe("eq." + carmen!.id);
        expect(url.searchParams.get("archived_at")).toBe("is.null");
        if (table === "pets") {
          expect(url.searchParams.get("select")).toContain("owners!inner(id)");
          expect(url.searchParams.get("owners.archived_at")).toBe("is.null");
        }
      }
      const pageParams = new URL(String(pageUrl)).searchParams;
      expect(pageParams.get("limit")).toBe(String(DEFAULT_PAGE_SIZE));
      expect(pageParams.get("offset")).toBe(String(DEFAULT_PAGE_SIZE));
    },
  );
});
