// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { viewer } = vi.hoisted(() => ({ viewer: vi.fn() }));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer: viewer }));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "fixtures" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { resetStore, store } from "@/lib/data/store";
import { GET as getDue } from "@/app/api/vaccinations/due/route";
import { GET as getArchive } from "@/app/api/archive/route";
import { GET as getAudit } from "@/app/api/audit/route";
import { GET as getUsers } from "@/app/api/users/route";
import { GET as getStock } from "@/app/api/tags/stock/route";
import { DEFAULT_PAGE_SIZE } from "@identipet/domain";

const ADMIN = {
  profile: { id: "a0000000-0000-4000-8000-000000000001", displayName: "Ana Reyes" },
  role: "administrator",
  active: true,
};

const STAFF = {
  profile: { id: "a0000000-0000-4000-8000-000000000002", displayName: "Dr Santos" },
  role: "veterinary_staff",
  active: true,
};

const FIELD = {
  profile: { id: "a0000000-0000-4000-8000-000000000003", displayName: "Field Officer" },
  role: "field_personnel",
  active: true,
};

function getReq(path: string, who: typeof ADMIN | typeof STAFF | typeof FIELD | null) {
  viewer.mockResolvedValue(who);
  return new NextRequest(new URL(path, "https://identipet.test"), { method: "GET" });
}

describe("server-side pagination on the five mobile list APIs", () => {
  beforeEach(() => {
    resetStore();
    viewer.mockReset();
  });

  it("paginates GET /api/vaccinations/due with default 20, custom pageSize, total, and clamping", async () => {
    const owner = store().owners[0]!;
    const templatePet = store().pets[0]!;
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const twoYearsAgo = new Date(Date.now() - 730 * 86_400_000).toISOString().slice(0, 10);

    for (let i = 0; i < 25; i += 1) {
      const petId = `00000000-0000-4000-8000-${String(100 + i).padStart(12, "0")}`;
      store().pets.push({
        ...templatePet,
        id: petId,
        ownerId: owner.id,
        name: `DuePet-${String(i).padStart(2, "0")}`,
        species: "dog",
        breed: "Aspin",
        sex: "male",
        color: "Brown",
        birthDate: null,
        distinguishingMarks: null,
        photoPath: null,
        registrationStatus: "verified",
        version: 1,
        archivedAt: null,
        archiveReason: null,
      });
      store().vaccinations.push({
        id: `00000000-0000-4000-9000-${String(100 + i).padStart(12, "0")}`,
        petId,
        vaccineName: "Anti-Rabies",
        dateAdministered: twoYearsAgo,
        nextDueDate: yesterday,
        dose: "1 mL",
        manufacturer: null,
        batchLot: null,
        administeredBy: null,
        facility: null,
        notes: null,
        correctedFromId: null,
        correctionReason: null,
        archivedAt: null,
        archiveReason: null,
      });
    }

    const res1 = await getDue(getReq("/api/vaccinations/due?page=1", FIELD));
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.rows).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(body1.total).toBeGreaterThanOrEqual(25);
    expect(body1.page).toBe(1);
    expect(body1.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(body1.pageCount).toBe(Math.ceil(body1.total / DEFAULT_PAGE_SIZE));
    expect(body1.overdue).toBeGreaterThanOrEqual(25);

    const resClamped = await getDue(getReq("/api/vaccinations/due?page=999&pageSize=10", FIELD));
    const bodyClamped = await resClamped.json();
    expect(bodyClamped.page).toBe(bodyClamped.pageCount);
    expect(bodyClamped.pageSize).toBe(10);
    expect(bodyClamped.rows.length).toBe(bodyClamped.total % 10 || 10);
  });

  it("paginates GET /api/tags/stock while preserving unpaged compatibility and manage_tags guard", async () => {
    for (let i = 0; i < 24; i += 1) {
      store().tags.push({
        id: `00000000-0000-4000-a000-${String(200 + i).padStart(12, "0")}`,
        petId: null,
        tokenHash: String(i).padStart(64, "a"),
        status: i % 2 === 0 ? "active" : "issued",
        issuedAt: "2026-09-15T00:00:00.000Z",
        verifiedAt: i % 2 === 0 ? "2026-09-15T00:00:00.000Z" : null,
        revokedAt: null,
        revokedReason: null,
        replacedTagId: null,
        label: `CDO-${String(500 + i).padStart(6, "0")}`,
      });
    }

    expect((await getStock(getReq("/api/tags/stock?page=1", FIELD))).status).toBe(403);

    const resPage1 = await getStock(getReq("/api/tags/stock?page=1", STAFF));
    expect(resPage1.status).toBe(200);
    const page1 = await resPage1.json();
    expect(page1.rows).toHaveLength(DEFAULT_PAGE_SIZE);
    expect(page1.total).toBeGreaterThanOrEqual(24);
    expect(page1.page).toBe(1);
    expect(page1.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(page1.pageCount).toBeGreaterThanOrEqual(2);
    expect(typeof page1.readyCount).toBe("number");

    const resClamped = await getStock(getReq("/api/tags/stock?page=99&pageSize=10", STAFF));
    const clamped = await resClamped.json();
    expect(clamped.page).toBe(clamped.pageCount);
    expect(clamped.rows.length).toBeLessThanOrEqual(10);

    // Unpaged callers still see all rows.
    const unpaged = await (await getStock(getReq("/api/tags/stock", STAFF))).json();
    expect(unpaged.rows.length).toBe(page1.total);
  });

  it("paginates GET /api/archive per section (owners, pets, tags) and enforces capabilities", async () => {
    const ownerBarangay = store().owners[0]!;
    const templatePet = store().pets[0]!;
    for (let i = 0; i < 6; i += 1) {
      const ownerId = `00000000-0000-4000-b000-${String(10 + i).padStart(12, "0")}`;
      store().owners.push({
        ...ownerBarangay,
        id: ownerId,
        firstName: `ArchOwner${i}`,
        middleName: null,
        lastName: "Test",
        fullName: `ArchOwner${i} Test`,
        contactNumber: null,
        email: null,
        addressLine: "CDO",
        hasHouseholdLocation: false,
        locationSource: null,
        locationVerifiedAt: null,
        registrationStatus: "verified",
        version: 1,
        archivedAt: `2026-09-10T0${i}:00:00.000Z`,
        archiveReason: "Duplicate",
      });
      store().pets.push({
        ...templatePet,
        id: `00000000-0000-4000-b100-${String(10 + i).padStart(12, "0")}`,
        ownerId,
        name: `ArchPet${i}`,
        species: "cat",
        breed: null,
        sex: "female",
        color: null,
        birthDate: null,
        distinguishingMarks: null,
        photoPath: null,
        registrationStatus: "verified",
        version: 1,
        archivedAt: `2026-09-10T0${i}:00:00.000Z`,
        archiveReason: "Moved",
      });
      store().tags.push({
        id: `00000000-0000-4000-b200-${String(10 + i).padStart(12, "0")}`,
        petId: null,
        tokenHash: String(i + 1).padStart(64, "b"),
        status: "revoked",
        issuedAt: "2026-09-01T00:00:00.000Z",
        verifiedAt: null,
        revokedAt: `2026-09-10T0${i}:00:00.000Z`,
        revokedReason: "Damaged",
        replacedTagId: null,
        label: `CDO-99000${i}`,
      });
    }

    expect((await getArchive(getReq("/api/archive?pageSize=2", FIELD))).status).toBe(403);

    const res = await getArchive(
      getReq("/api/archive?ownersPage=2&petsPage=1&tagsPage=3&pageSize=2", STAFF),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.owners).toHaveLength(2);
    expect(body.pets).toHaveLength(2);
    expect(body.tags).toHaveLength(2);
    expect(body.pagination.owners.page).toBe(2);
    expect(body.pagination.owners.total).toBeGreaterThanOrEqual(6);
    expect(body.pagination.pets.page).toBe(1);
    expect(body.pagination.tags.page).toBe(3);
  });

  it("paginates GET /api/audit (events & scans) with total counts and clamping", async () => {
    for (let i = 0; i < 25; i += 1) {
      store().auditEvents.push({
        id: `audit-${i}`,
        occurredAt: `2026-09-20T00:${String(i).padStart(2, "0")}:00.000Z`,
        actorId: null,
        actorName: "Staff",
        actorRole: "administrator",
        action: "pet.updated",
        entityTable: "pets",
        entityId: null,
        reason: null,
        changes: [],
      });
      store().scanEvents.push({
        id: String(1000 + i),
        occurredAt: `2026-09-20T01:${String(i).padStart(2, "0")}:00.000Z`,
        petId: null,
        actorId: null,
        result: "known",
        source: "online",
      });
    }

    expect((await getAudit(getReq("/api/audit?eventsPage=1", FIELD))).status).toBe(403);

    const res = await getAudit(getReq("/api/audit?eventsPage=2&scansPage=99&pageSize=10", ADMIN));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.events).toHaveLength(10);
    expect(body.pagination.events.page).toBe(2);
    expect(body.pagination.events.total).toBeGreaterThanOrEqual(25);
    expect(body.pagination.scans.page).toBe(body.pagination.scans.pageCount);
    expect(body.pagination.scans.total).toBeGreaterThanOrEqual(25);
  });

  it("paginates GET /api/users profiles with total counts, clamping, and manage_users guard", async () => {
    for (let i = 0; i < 6; i += 1) {
      store().profiles.push({
        id: `00000000-0000-4000-c000-${String(10 + i).padStart(12, "0")}`,
        displayName: `Extra User ${i}`,
        role: "field_personnel",
        active: true,
        createdAt: "2026-09-01T00:00:00.000Z",
      });
    }

    expect((await getUsers(getReq("/api/users?page=1", STAFF))).status).toBe(403);

    const res = await getUsers(getReq("/api/users?page=2&pageSize=3", ADMIN));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.profiles).toHaveLength(3);
    expect(body.page).toBe(2);
    expect(body.pageSize).toBe(3);
    expect(body.total).toBeGreaterThanOrEqual(9);
    expect(body.pageCount).toBe(Math.ceil(body.total / 3));

    const clamped = await (await getUsers(getReq("/api/users?page=99&pageSize=3", ADMIN))).json();
    expect(clamped.page).toBe(clamped.pageCount);
  });
});
