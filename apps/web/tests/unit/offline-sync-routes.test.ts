// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { viewer, budget } = vi.hoisted(() => ({
  viewer: vi.fn(),
  budget: vi.fn(),
}));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer: viewer }));
vi.mock("@/lib/rate-limit/limiter", () => ({ spendRateLimit: budget }));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "fixtures" }));

import { POST as registerTag } from "@/app/api/tags/stock/offline/route";
import { POST as sync } from "@/app/api/sync/route";
import { POST as receipts } from "@/app/api/sync/receipts/route";
import { POST as resolve } from "@/app/api/scan/resolve/route";
import { store } from "@/lib/data/store";

const FIELD = {
  profile: { id: "a0000000-0000-4000-8000-000000000001" },
  role: "field_personnel",
  active: true,
};

function request(body: object, path = "/api/sync") {
  return new NextRequest(new URL(path, "https://identipet.test"), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function scan(clientOperationId = crypto.randomUUID()) {
  return {
    clientOperationId,
    entity: "scan_event",
    capturedAt: Date.UTC(2026, 10, 21, 12),
    payload: { method: "nfc", outcome: "unresolved_offline" },
  };
}

function registrationOperations() {
  const parent = {
    clientOperationId: crypto.randomUUID(),
    entity: "owner_draft",
    capturedAt: Date.now(),
    payload: {
      firstName: "Test",
      lastName: "Household",
      middleName: "",
      contactNumber: "",
      email: "",
      addressLine: "",
      barangayId: "",
    },
  };
  const child = {
    clientOperationId: crypto.randomUUID(),
    entity: "pet_draft",
    capturedAt: Date.now(),
    ownerClientOperationId: parent.clientOperationId,
    payload: {
      name: "Test pet",
      species: "dog",
      breed: "",
      sex: "male",
      color: "",
      birthDate: "",
      distinguishingMarks: "",
    },
  };
  return { parent, child };
}

beforeEach(() => {
  viewer.mockReset().mockResolvedValue(FIELD);
  budget.mockReset().mockResolvedValue({ allowed: true });
});

describe("offline sync routes", () => {
  it("checks the viewer before consuming a request body", async () => {
    viewer.mockResolvedValue(null);
    const upload = request({ operations: [] });
    expect((await sync(upload)).status).toBe(401);
    expect(upload.bodyUsed).toBe(false);
    expect(budget).not.toHaveBeenCalled();
  });

  it("refuses a body larger than 512 KiB without Content-Length", async () => {
    const upload = request({ operations: [], padding: "\u00e9".repeat(270_000) });
    expect(upload.headers.get("content-length")).toBeNull();
    expect((await sync(upload)).status).toBe(413);
    expect(budget).not.toHaveBeenCalled();
  });

  it("applies valid neighbors and indexes a malformed item without echoing its ID", async () => {
    const first = scan();
    const second = scan();
    const response = await sync(
      request({ operations: [first, { clientOperationId: "private" }, second] }),
    );
    expect(response.status).toBe(200);
    expect(budget).toHaveBeenCalledWith("sync", FIELD.profile.id, 3);
    expect(await response.json()).toMatchObject({
      simulated: true,
      outcomes: [
        {
          index: 0,
          clientOperationId: first.clientOperationId,
          status: "applied",
          profileId: FIELD.profile.id,
        },
        { index: 1, clientOperationId: "", status: "rejected", reasonCode: "invalid_payload" },
        {
          index: 2,
          clientOperationId: second.clientOperationId,
          status: "applied",
          profileId: FIELD.profile.id,
        },
      ],
    });
  });

  it("rejects a queued animal with an unknown or missing sex as one fixable item", async () => {
    const unknown = registrationOperations().child;
    unknown.payload.sex = "unknown";
    const missing = registrationOperations().child;
    const { sex: _dropped, ...withoutSex } = missing.payload;
    const update = {
      clientOperationId: crypto.randomUUID(),
      entity: "pet_update",
      capturedAt: Date.now(),
      petId: crypto.randomUUID(),
      baseVersion: 1,
      payload: { sex: "unknown" },
    };
    const neighbour = scan();
    const response = await sync(
      request({
        operations: [unknown, { ...missing, payload: withoutSex }, update, neighbour],
      }),
    );
    expect(response.status).toBe(200);
    const fix = {
      status: "rejected",
      reasonCode: "invalid_payload",
      reason: "Choose Male or Female.",
      fieldErrors: { sex: ["Choose Male or Female."] },
    };
    expect(await response.json()).toMatchObject({
      outcomes: [
        { index: 0, clientOperationId: unknown.clientOperationId, ...fix },
        { index: 1, clientOperationId: missing.clientOperationId, ...fix },
        { index: 2, clientOperationId: update.clientOperationId, ...fix },
        { index: 3, clientOperationId: neighbour.clientOperationId, status: "applied" },
      ],
    });
  });

  it("returns the original receipt on overlapping sends and keeps receipt lookup actor-scoped", async () => {
    const operation = scan();
    const input = { operations: [operation] };
    const [first, second] = await Promise.all([sync(request(input)), sync(request(input))]);
    const {
      outcomes: [applied],
    } = await first.json();
    const {
      outcomes: [duplicate],
    } = await second.json();
    expect(applied.status).toBe("applied");
    expect(duplicate).toEqual({ ...applied, status: "duplicate" });
    expect(
      store().scanEvents.filter((event) => event.clientOperationId === operation.clientOperationId),
    ).toHaveLength(1);

    const lookup = { clientOperationIds: [operation.clientOperationId] };
    const lookupRequest = () => request(lookup, "/api/sync/receipts");
    expect(await (await receipts(lookupRequest())).json()).toMatchObject({
      simulated: true,
      receipts: [
        {
          status: "applied",
          entity: "scan_event",
          entityId: applied.entityId,
          persistedAt: applied.persistedAt,
        },
      ],
    });
    viewer.mockResolvedValue({
      ...FIELD,
      profile: { id: "another-person" },
      role: "administrator",
    });
    expect(await (await receipts(lookupRequest())).json()).toMatchObject({
      receipts: [{ status: "not_found", clientOperationId: operation.clientOperationId }],
    });
  });

  it("returns a retryable indexed outcome when the batch is rate-limited", async () => {
    budget.mockResolvedValue({ allowed: false, retryAfterSeconds: 15 });
    const response = await sync(request({ operations: [scan(), null] }));
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("15");
    expect(await response.json()).toMatchObject({
      outcomes: [
        { index: 0, status: "failed", reasonCode: "rate_limited" },
        { index: 1, status: "rejected", reasonCode: "invalid_payload" },
      ],
    });
  });

  it("refuses inactive viewers on both endpoints", async () => {
    viewer.mockResolvedValue({ ...FIELD, active: false });
    expect((await sync(request({ operations: [scan()] }))).status).toBe(401);
    expect((await receipts(request({ clientOperationIds: [] }, "/api/sync/receipts"))).status).toBe(
      401,
    );
  });

  it("rejects old queued registrations individually while syncing scans", async () => {
    const { parent, child } = registrationOperations();
    const capturedLocation = {
      clientOperationId: crypto.randomUUID(),
      entity: "household_location",
      ownerClientOperationId: parent.clientOperationId,
      capturedAt: parent.capturedAt,
      payload: {
        longitude: 124.65,
        latitude: 8.48,
        accuracyM: 4,
        source: "manual_pin",
        consentGiven: true,
      },
    };
    const scanItem = scan();
    const response = await sync(
      request({ operations: [child, parent, capturedLocation, scanItem] }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      outcomes: [
        ...[child, parent, capturedLocation].map(({ clientOperationId }, index) => ({
          clientOperationId,
          index,
          status: "rejected",
          reasonCode: "forbidden",
          reason: "You do not have permission to register owners or pets.",
        })),
        { index: 3, clientOperationId: scanItem.clientOperationId, status: "applied" },
      ],
    });
  });

  it("refuses offline tag registration before reading the body", async () => {
    const upload = request({}, "/api/tags/stock/offline");
    const response = await registerTag(upload);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "forbidden",
      message: "You do not have permission to register owners or pets.",
    });
    expect(upload.bodyUsed).toBe(false);
  });

  it.each(["forward", "transient"] as const)(
    "retries dependent operations after a %s parent",
    async (kind) => {
      viewer.mockResolvedValue({ ...FIELD, grants: { register_records: true } });
      const { parent, child } = registrationOperations();
      if (kind === "forward") {
        const response = await sync(request({ operations: [child, parent] }));
        expect(await response.json()).toMatchObject({
          outcomes: [
            { index: 0, status: "failed", reasonCode: "parent_pending" },
            { index: 1, status: "applied" },
          ],
        });
      } else {
        const push = vi.spyOn(store().owners, "push").mockImplementationOnce(() => {
          throw new Error("test fixture write failure");
        });
        try {
          const response = await sync(request({ operations: [parent, child] }));
          expect(await response.json()).toMatchObject({
            outcomes: [
              { index: 0, status: "failed", reasonCode: "server_error" },
              { index: 1, status: "failed", reasonCode: "parent_retryable" },
            ],
          });
        } finally {
          push.mockRestore();
        }
        expect(await (await sync(request({ operations: [parent] }))).json()).toMatchObject({
          outcomes: [{ status: "applied" }],
        });
      }
      expect(await (await sync(request({ operations: [child] }))).json()).toMatchObject({
        outcomes: [{ status: "applied", index: 0 }],
      });
    },
  );
});

describe("correlated online scans", () => {
  it("returns the same event time when an online recording is retried through sync", async () => {
    const operation = scan();
    const online = await resolve(
      request(
        {
          payload: "unreadable test value",
          clientEventId: operation.clientOperationId,
        },
        "/api/scan/resolve",
      ),
    );
    expect(online.status).toBe(200);
    const recorded = await online.json();
    expect(recorded).toMatchObject({
      result: "malformed",
      clientEventId: operation.clientOperationId,
      persistedAt: expect.any(String),
    });

    const offline = await sync(request({ operations: [operation] }));
    expect(await offline.json()).toMatchObject({
      outcomes: [{ status: "duplicate", persistedAt: recorded.persistedAt }],
    });
    expect(
      store().scanEvents.filter((event) => event.clientOperationId === operation.clientOperationId),
    ).toHaveLength(1);
  });

  it("does not record typed tag lookups even when supplied an event ID", async () => {
    const clientEventId = crypto.randomUUID();
    const response = await resolve(
      request({ payload: "CDO-123456", clientEventId }, "/api/scan/resolve"),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).persistedAt).toBeUndefined();
    expect(store().scanEvents.some((event) => event.clientOperationId === clientEventId)).toBe(
      false,
    );
  });
});

describe("phase 2 fixture sync", () => {
  it("projects identification using the current role when replaying", async () => {
    const tag = store().tags.find((candidate) => candidate.status === "active" && candidate.petId)!;
    const original = scan();
    const operation = { ...original, payload: { ...original.payload, tokenDigest: tag.tokenHash } };
    const input = { operations: [operation] };
    const first = await sync(request(input));
    const {
      outcomes: [applied],
    } = await first.json();
    expect(applied).toMatchObject({
      status: "applied",
      identification: { result: "known", pet: { owner: null } },
    });
    expect(JSON.stringify(applied)).not.toContain(tag.tokenHash);
    expect(
      store().scanEvents.find((entry) => entry.clientOperationId === operation.clientOperationId),
    ).toMatchObject({ source: "offline_queued", result: "unresolved", petId: null });

    viewer.mockResolvedValue({ ...FIELD, role: "veterinary_staff" });
    const second = await sync(request(input));
    const {
      outcomes: [duplicate],
    } = await second.json();
    expect(duplicate).toMatchObject({
      status: "duplicate",
      entityId: applied.entityId,
      persistedAt: applied.persistedAt,
      identification: { result: "known", pet: { owner: { fullName: expect.any(String) } } },
    });
  });

  it("checks versions, grants and archive rules before writing", async () => {
    const pet = store().pets.find(
      (candidate) => !candidate.archivedAt && candidate.registrationStatus === "verified",
    )!;
    const input = (entity: string, target: object, payload: object, baseVersion: number) => ({
      clientOperationId: crypto.randomUUID(),
      capturedAt: Date.now(),
      entity,
      ...target,
      baseVersion,
      payload,
    });
    const current = pet.version;
    const edit = input("pet_update", { petId: pet.id }, { name: "Phase two animal" }, current);
    const apply = async (...operations: unknown[]) => {
      const response = await sync(request({ operations }));
      const { outcomes } = await response.json();
      return outcomes;
    };
    expect(await apply(edit)).toMatchObject([{ status: "rejected", reasonCode: "forbidden" }]);
    viewer.mockResolvedValue({ ...FIELD, grants: { edit_verified_records: true } });
    const [applied] = await apply(edit);
    expect(applied).toMatchObject({ status: "applied", version: current + 1 });
    expect(await apply(edit)).toEqual([{ ...applied, status: "duplicate" }]);
    expect(await apply(input("pet_archive", { petId: pet.id }, {}, current))).toMatchObject([
      { status: "rejected", reasonCode: "conflict", currentVersion: current + 1 },
    ]);
    const owner = store().owners.find((candidate) => candidate.id === pet.ownerId)!;
    expect(
      await apply(input("owner_archive", { ownerId: owner.id }, {}, owner.version)),
    ).toMatchObject([
      {
        status: "rejected",
        reasonCode: "conflict",
        reason: expect.stringContaining("registered animals"),
      },
    ]);
  });
});
