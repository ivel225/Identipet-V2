// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { viewer } = vi.hoisted(() => ({ viewer: vi.fn() }));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer: viewer }));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "fixtures" }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { POST as registerOffline } from "@/app/api/tags/stock/offline/route";
import { renameTagLabel } from "@/lib/data/writes";
import { store } from "@/lib/data/store";

const STAFF = {
  profile: { id: "a0000000-0000-4000-8000-000000000002", displayName: "Dr Santos" },
  role: "veterinary_staff",
  active: true,
};

const FIELD = {
  profile: { id: "a0000000-0000-4000-8000-000000000001", displayName: "Field Officer" },
  role: "field_personnel",
  active: true,
};

function postJson(path: string, body: object) {
  return new NextRequest(new URL(path, "https://identipet.test"), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

async function importLinkRoute() {
  return await import("@/app/api/tags/[id]/link/route");
}

beforeEach(() => {
  viewer.mockReset().mockResolvedValue(STAFF);
});

describe("linking a tag by permanent tagId", () => {
  it("links the original collar by tagId even after its label is renamed and reused on another collar", async () => {
    const { POST: linkById } = await importLinkRoute();
    const petId =
      store().pets.find(
        (p) =>
          !p.archivedAt &&
          !store().tags.some(
            (t) => t.petId === p.id && (t.status === "active" || t.status === "issued"),
          ),
      )?.id ?? store().pets[1]!.id;

    const regA = await registerOffline(
      postJson("/api/tags/stock/offline", {
        operationId: crypto.randomUUID(),
        payload: "identipet:v1:1111111111111111111111111111aaaa",
        proposedLabel: "CDO-000801",
        confirmed: true,
      }),
    );
    expect(regA.status).toBe(201);
    const { tagId: tagIdA } = (await regA.json()) as { tagId: string };

    const renamed = await renameTagLabel(tagIdA, "CDO-000899", {
      actor: { id: STAFF.profile.id, name: "Dr Santos", role: "veterinary_staff" },
      action: "tag.label_changed",
      changes: [{ field: "label", before: "CDO-000801", after: "CDO-000899" }],
    });
    expect(renamed).toBe("renamed");

    const regB = await registerOffline(
      postJson("/api/tags/stock/offline", {
        operationId: crypto.randomUUID(),
        payload: "identipet:v1:2222222222222222222222222222bbbb",
        proposedLabel: "CDO-000801",
        confirmed: true,
      }),
    );
    expect(regB.status).toBe(201);
    const { tagId: tagIdB, label: labelB } = (await regB.json()) as {
      tagId: string;
      label: string;
    };
    expect(labelB).toBe("CDO-000801");

    const response = await linkById(postJson(`/api/tags/${tagIdA}/link`, { petId }), {
      params: Promise.resolve({ id: tagIdA }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { tagId: string; label: string };
    expect(body).toMatchObject({ tagId: tagIdA, label: "CDO-000899" });

    expect(store().tags.find((t) => t.id === tagIdA)?.petId).toBe(petId);
    expect(store().tags.find((t) => t.id === tagIdB)?.petId).toBeNull();
  });

  it("succeeds idempotently when the same collar is linked again to the same pet without duplicating audit events", async () => {
    const { POST: linkById } = await importLinkRoute();
    const pet = store().pets.find(
      (p) =>
        !p.archivedAt &&
        !store().tags.some(
          (t) => t.petId === p.id && (t.status === "active" || t.status === "issued"),
        ),
    )!;

    const reg = await registerOffline(
      postJson("/api/tags/stock/offline", {
        operationId: crypto.randomUUID(),
        payload: "identipet:v1:3333333333333333333333333333cccc",
        proposedLabel: "CDO-000802",
        confirmed: true,
      }),
    );
    const { tagId } = (await reg.json()) as { tagId: string };

    const first = await linkById(postJson(`/api/tags/${tagId}/link`, { petId: pet.id }), {
      params: Promise.resolve({ id: tagId }),
    });
    expect(first.status).toBe(200);
    const auditsAfterFirst = store().auditEvents.filter(
      (e) => e.entityTable === "nfc_tags" && e.entityId === tagId && e.action === "tag.assigned",
    ).length;
    expect(auditsAfterFirst).toBe(1);

    const second = await linkById(postJson(`/api/tags/${tagId}/link`, { petId: pet.id }), {
      params: Promise.resolve({ id: tagId }),
    });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ tagId, label: "CDO-000802" });
    const auditsAfterSecond = store().auditEvents.filter(
      (e) => e.entityTable === "nfc_tags" && e.entityId === tagId && e.action === "tag.assigned",
    ).length;
    expect(auditsAfterSecond).toBe(1);
  });

  it("enforces auth, permissions, verification, and conflict rules", async () => {
    const { POST: linkById } = await importLinkRoute();
    const pet = store().pets.find(
      (p) =>
        !p.archivedAt &&
        !store().tags.some(
          (t) => t.petId === p.id && (t.status === "active" || t.status === "issued"),
        ),
    )!;

    const unconfirmed = await registerOffline(
      postJson("/api/tags/stock/offline", {
        operationId: crypto.randomUUID(),
        payload: "identipet:v1:4444444444444444444444444444dddd",
        proposedLabel: "CDO-000803",
        confirmed: false,
      }),
    );
    const { tagId: issuedId } = (await unconfirmed.json()) as { tagId: string };

    const notVerified = await linkById(postJson(`/api/tags/${issuedId}/link`, { petId: pet.id }), {
      params: Promise.resolve({ id: issuedId }),
    });
    expect(notVerified.status).toBe(422);
    expect((await notVerified.json()).error).toBe("not_verified");

    const active = await registerOffline(
      postJson("/api/tags/stock/offline", {
        operationId: crypto.randomUUID(),
        payload: "identipet:v1:5555555555555555555555555555eeee",
        proposedLabel: "CDO-000804",
        confirmed: true,
      }),
    );
    const { tagId: activeId } = (await active.json()) as { tagId: string };
    await linkById(postJson(`/api/tags/${activeId}/link`, { petId: pet.id }), {
      params: Promise.resolve({ id: activeId }),
    });

    const otherPet = store().pets.find((p) => p.id !== pet.id && !p.archivedAt)!;
    const wrongPet = await linkById(
      postJson(`/api/tags/${activeId}/link`, { petId: otherPet.id }),
      {
        params: Promise.resolve({ id: activeId }),
      },
    );
    expect(wrongPet.status).toBe(422);
    expect((await wrongPet.json()).error).toBe("already_linked");

    // Inactive tag even on the same pet must remain refused.
    const tagObj = store().tags.find((t) => t.id === activeId)!;
    tagObj.status = "revoked";
    const revokedSamePet = await linkById(
      postJson(`/api/tags/${activeId}/link`, { petId: pet.id }),
      {
        params: Promise.resolve({ id: activeId }),
      },
    );
    expect(revokedSamePet.status).toBe(422);
    expect((await revokedSamePet.json()).error).toBe("inactive");

    viewer.mockResolvedValue(FIELD);
    expect(
      (
        await linkById(postJson(`/api/tags/${activeId}/link`, { petId: pet.id }), {
          params: Promise.resolve({ id: activeId }),
        })
      ).status,
    ).toBe(403);

    viewer.mockResolvedValue(null);
    expect(
      (
        await linkById(postJson(`/api/tags/${activeId}/link`, { petId: pet.id }), {
          params: Promise.resolve({ id: activeId }),
        })
      ).status,
    ).toBe(401);
  });
});

describe("database errors while linking", () => {
  it.each(["PGRST202", "42883", "08006"])("returns a retryable 503 for %s", async (code) => {
    vi.resetModules();
    vi.doMock("@/lib/data/source", () => ({ DATA_SOURCE: "supabase" }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({ rpc: async () => ({ data: null, error: { code } }) }),
    }));
    const { POST } = await importLinkRoute();
    const id = "a0000000-0000-4000-8000-000000000001";
    const response = await POST(postJson(`/api/tags/${id}/link`, { petId: id }), {
      params: Promise.resolve({ id }),
    });
    expect(response.status).toBe(503);
    vi.doUnmock("@/lib/data/source");
    vi.doUnmock("@/lib/supabase/server");
  });

  it("keeps unique conflicts as pet_has_tag", async () => {
    vi.resetModules();
    vi.doMock("@/lib/data/source", () => ({ DATA_SOURCE: "supabase" }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({ rpc: async () => ({ data: null, error: { code: "23505" } }) }),
    }));
    const { POST } = await importLinkRoute();
    const id = "a0000000-0000-4000-8000-000000000001";
    const response = await POST(postJson(`/api/tags/${id}/link`, { petId: id }), {
      params: Promise.resolve({ id }),
    });
    expect(response.status).toBe(422);
    expect((await response.json()).error).toBe("pet_has_tag");
    vi.doUnmock("@/lib/data/source");
    vi.doUnmock("@/lib/supabase/server");
  });

  it("returns 503 from confirmation if the pet link is temporarily unavailable", async () => {
    vi.resetModules();
    vi.doMock("@/lib/data/source", () => ({ DATA_SOURCE: "supabase" }));
    vi.doMock("@/lib/supabase/server", () => ({
      createClient: async () => ({
        rpc: async () => ({ data: null, error: { code: "PGRST202" } }),
      }),
    }));
    vi.doMock("@/lib/data/repository", () => ({
      findTagByTokenHash: async () => ({
        id: "tag",
        petId: null,
        status: "active",
        label: "CDO-1",
      }),
      getPet: async () => ({ name: "Pet" }),
    }));
    const { POST } = await import("@/app/api/tags/confirm/route");
    const response = await POST(
      postJson("/api/tags/confirm", {
        payload: "identipet:v1:1111111111111111111111111111aaaa",
        petId: "pet",
      }),
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "unavailable", linked: false });
    vi.doUnmock("@/lib/data/source");
    vi.doUnmock("@/lib/supabase/server");
    vi.doUnmock("@/lib/data/repository");
  });
});
