// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { viewer, rateLimit } = vi.hoisted(() => ({ viewer: vi.fn(), rateLimit: vi.fn() }));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer: viewer, getExplicitViewer: viewer }));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "fixtures" }));
vi.mock("@/lib/rate-limit/limiter", () => ({ spendRateLimit: rateLimit }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { GET as ownersSearch } from "@/app/api/owners/search/route";
import { GET as petsList } from "@/app/api/pets/list/route";
import { GET as petsSearch } from "@/app/api/pets/search/route";
import { resetStore, store } from "@/lib/data/store";
import { DEFAULT_PAGE_SIZE, SUGGESTION_LIMIT } from "@identipet/domain";

const ADMIN = {
  profile: { id: "a0000000-0000-4000-8000-000000000001", displayName: "Test Admin" },
  role: "administrator",
  active: true,
};

const iso = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;

function request(path: string) {
  return new NextRequest(new URL(path, "https://identipet.test"));
}

function seedRegister() {
  const owner = store().owners[0]!;
  const pet = store().pets[0]!;
  store().owners = Array.from({ length: 30 }, (_, index) => ({
    ...owner,
    id: `owner-suggest-${String(index).padStart(2, "0")}`,
    firstName: `Jamie${String(index).padStart(2, "0")}`,
    lastName: "Recent",
    fullName: `Jamie${String(index).padStart(2, "0")} Recent`,
    createdAt: iso(index + 1),
    archivedAt: null,
  }));
  store().pets = Array.from({ length: 30 }, (_, index) => ({
    ...pet,
    id: `pet-suggest-${String(index).padStart(2, "0")}`,
    ownerId: store().owners[index]!.id,
    name: `Jolly${String(index).padStart(2, "0")}`,
    createdAt: iso(index + 1),
    archivedAt: null,
  }));
}

beforeEach(() => {
  resetStore();
  viewer.mockReset().mockResolvedValue(ADMIN);
  rateLimit.mockReset().mockResolvedValue({ allowed: true, retryAfterSeconds: 0 });
  seedRegister();
});

describe("suggestion search endpoints", () => {
  it.each([
    ["owner search", ownersSearch, "/api/owners/search?q=Jamie00", "rows"],
    ["pet list", petsList, "/api/pets/list?q=Jolly00", "rows"],
    ["pet search", petsSearch, "/api/pets/search?q=Jolly00", "results"],
  ] as const)("%s returns the record's registration timestamp", async (_name, route, path, key) => {
    const response = await route(request(path));
    expect(response.status).toBe(200);
    expect((await response.json())[key]).toMatchObject([{ createdAt: iso(1) }]);
  });

  it("returns ten most recently registered owners for suggest=1 with no query", async () => {
    const response = await ownersSearch(request("/api/owners/search?suggest=1"));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ total: 30, page: 1, pageCount: 3 });
    expect(body.rows).toHaveLength(SUGGESTION_LIMIT);
    expect(body.rows.map((row: { id: string }) => row.id)).toEqual(
      Array.from(
        { length: 10 },
        (_, index) => `owner-suggest-${String(29 - index).padStart(2, "0")}`,
      ),
    );
  });

  it("uses name ordering for a typed owner suggestion and leaves ordinary browse page size unchanged", async () => {
    const suggested = await (
      await ownersSearch(request("/api/owners/search?suggest=1&q=Jamie"))
    ).json();
    expect(suggested.rows).toHaveLength(SUGGESTION_LIMIT);
    expect(suggested.rows[0].id).toBe("owner-suggest-00");

    const ordinary = await (await ownersSearch(request("/api/owners/search"))).json();
    expect(ordinary.rows).toHaveLength(DEFAULT_PAGE_SIZE);
  });

  it("returns ten recent pets for an empty query and accepts one-character filtering", async () => {
    const recent = await petsSearch(request("/api/pets/search"));
    const recentBody = await recent.json();
    expect(recent.status).toBe(200);
    expect(recentBody.results).toHaveLength(SUGGESTION_LIMIT);
    expect(recentBody.results[0].id).toBe("pet-suggest-29");

    const oneCharacter = await petsSearch(request("/api/pets/search?q=J"));
    const oneCharacterBody = await oneCharacter.json();
    expect(oneCharacter.status).toBe(200);
    expect(oneCharacterBody.results).toHaveLength(SUGGESTION_LIMIT);
    expect(
      oneCharacterBody.results.every((row: { name: string }) => row.name.startsWith("J")),
    ).toBe(true);
  });
});
