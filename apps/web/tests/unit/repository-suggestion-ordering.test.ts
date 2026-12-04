// @vitest-environment node
import { createClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { transport } = vi.hoisted(() => ({ transport: vi.fn<typeof fetch>() }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () =>
    createClient("https://supabase.test", "test-key", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: transport },
    }),
}));

import {
  listOwnersPage as listOwnersPageInSupabase,
  listPetsPage as listPetsPageInSupabase,
} from "@/lib/data/repository.supabase";
import {
  listOwnersPage as listOwnersPageInFixtures,
  listPetsPage as listPetsPageInFixtures,
} from "@/lib/data/repository.fixtures";
import { resetStore, store } from "@/lib/data/store";

const iso = (day: number) => `2026-12-${String(day).padStart(2, "0")}T00:00:00.000Z`;

describe("recent suggestions order", () => {
  beforeEach(() => {
    resetStore();
    transport.mockReset().mockImplementation(async (_input, init) => {
      if (init?.method === "HEAD")
        return new Response(null, { headers: { "Content-Range": "*/2" } });
      const url = new URL(String(_input));
      const rows = url.pathname.endsWith("/owners")
        ? ["a", "b"].map((id, index) => ({
            id,
            first_name: `Owner ${id}`,
            middle_name: null,
            last_name: "Test",
            full_name: `Owner ${id} Test`,
            contact_number: null,
            email: null,
            address_line: null,
            barangay_id: null,
            has_household_location: false,
            location_source: null,
            location_verified_at: null,
            registration_status: "verified",
            created_at: iso(index + 1),
            updated_at: iso(index + 1),
            version: 1,
            archived_at: null,
            archive_reason: null,
            barangays: null,
          }))
        : ["a", "b"].map((id, index) => ({
            id,
            owner_id: "owner-a",
            name: `Pet ${id}`,
            species: "dog",
            breed: null,
            sex: "unknown",
            color: null,
            birth_date: null,
            distinguishing_marks: null,
            photo_path: null,
            registration_status: "verified",
            created_at: iso(index + 1),
            updated_at: iso(index + 1),
            version: 1,
            archived_at: null,
            archive_reason: null,
          }));
      return Response.json(rows);
    });
    const owner = store().owners[0]!;
    const pet = store().pets[0]!;
    store().owners = [
      { ...owner, id: "owner-a", fullName: "A", createdAt: iso(1) },
      { ...owner, id: "owner-b", fullName: "B", createdAt: iso(2) },
    ];
    store().pets = [
      { ...pet, id: "pet-a", name: "A", createdAt: iso(1) },
      { ...pet, id: "pet-b", name: "B", createdAt: iso(2) },
    ];
  });

  it("orders fixture owners and pets by createdAt descending with id as a stable tie-break", async () => {
    store().owners.push({ ...store().owners[1]!, id: "owner-c", fullName: "C", createdAt: iso(2) });
    store().pets.push({ ...store().pets[1]!, id: "pet-c", name: "C", createdAt: iso(2) });

    expect(
      (await listOwnersPageInFixtures({}, { page: 1, pageSize: 10, order: "recent" })).rows.map(
        (x) => x.id,
      ),
    ).toEqual(["owner-b", "owner-c", "owner-a"]);
    expect(
      (await listPetsPageInFixtures({}, { page: 1, pageSize: 10, order: "recent" })).rows.map(
        (x) => x.id,
      ),
    ).toEqual(["pet-b", "pet-c", "pet-a"]);
  });

  it("asks Supabase to order owner and pet pages by created_at desc then id", async () => {
    await listOwnersPageInSupabase({}, { page: 1, pageSize: 10, order: "recent" });
    await listPetsPageInSupabase({}, { page: 1, pageSize: 10, order: "recent" });

    const ordered = transport.mock.calls
      .filter(([_input, init]) => init?.method !== "HEAD")
      .map(([input]) => new URL(String(input)).searchParams.get("order"));
    expect(ordered).toEqual(["created_at.desc,id.asc", "created_at.desc,id.asc"]);
  });
});
