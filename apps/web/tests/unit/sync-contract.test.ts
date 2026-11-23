import { describe, expect, it } from "vitest";
import {
  isTerminal,
  retryDelayMs,
  syncOperationSchema,
  syncRequestSchema,
  syncReceiptRequestSchema,
  type SyncOperationOutcome,
} from "@identipet/domain";

const OP_ID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("isTerminal", () => {
  it.each([
    ["applied", { clientOperationId: OP_ID, status: "applied", entityId: "x" }, true],
    ["duplicate", { clientOperationId: OP_ID, status: "duplicate", entityId: "x" }, true],
    ["rejected", { clientOperationId: OP_ID, status: "rejected", reason: "no owner" }, true],
    ["failed", { clientOperationId: OP_ID, status: "failed", reason: "timeout" }, false],
  ])("%s -> %s", (_label, outcome, expected) => {
    expect(isTerminal(outcome as SyncOperationOutcome)).toBe(expected);
  });

  it("treats duplicate as SUCCESS, not an error", () => {
    // This is the crux of idempotent retry. If a device treated `duplicate` as
    // a failure it would retry forever against a server that has already done
    // the work - the exact loop the design exists to prevent.
    const duplicate: SyncOperationOutcome = {
      clientOperationId: OP_ID,
      status: "duplicate",
      entityId: "abc",
    };
    expect(isTerminal(duplicate)).toBe(true);
  });
});

describe("retryDelayMs", () => {
  it("grows exponentially with attempts", () => {
    const delays = [0, 1, 2, 3, 4].map((n) => retryDelayMs(n, OP_ID));
    for (let i = 1; i < delays.length; i++) {
      expect(delays[i]!).toBeGreaterThan(delays[i - 1]!);
    }
  });

  it("caps the exponential term so a long outage does not push retries into next week", () => {
    // Ceiling is 60s of base, plus up to 999ms of jitter.
    expect(retryDelayMs(50, OP_ID)).toBeLessThanOrEqual(60_000 + 999);
  });

  it("is deterministic for the same operation", () => {
    // Stable across app restarts: the same queued item always waits the same
    // extra time, so behaviour is reproducible when debugging a stuck queue.
    expect(retryDelayMs(3, OP_ID)).toBe(retryDelayMs(3, OP_ID));
  });

  it("spreads distinct operations apart", () => {
    // A whole barangay's phones regaining signal at once must not retry in
    // lockstep. Jitter derived from the id is what separates them.
    const ids = Array.from(
      { length: 40 },
      (_, i) => `3f2504e0-4f89-41d3-9a0c-0305e82c33${String(i).padStart(2, "0")}`,
    );
    const delays = new Set(ids.map((id) => retryDelayMs(2, id)));
    expect(delays.size).toBeGreaterThan(20);
  });

  it("never returns a negative delay, even for a nonsense attempt count", () => {
    expect(retryDelayMs(-5, OP_ID)).toBeGreaterThanOrEqual(0);
  });
});

describe("syncOperationSchema", () => {
  const ownerOp = {
    clientOperationId: OP_ID,
    entity: "owner_draft",
    capturedAt: 1_756_000_000_000,
    payload: {
      firstName: "Ana",
      middleName: "",
      lastName: "Reyes",
      contactNumber: "",
      email: "",
      addressLine: "",
      barangayId: "",
    },
  };

  it("accepts a well-formed owner draft", () => {
    expect(syncOperationSchema.safeParse(ownerOp).success).toBe(true);
  });

  it("requires a UUID operation id, because it is the idempotency key", () => {
    const bad = { ...ownerOp, clientOperationId: "not-a-uuid" };
    expect(syncOperationSchema.safeParse(bad).success).toBe(false);
  });

  it("rejects an unknown entity rather than passing it through", () => {
    const bad = { ...ownerOp, entity: "vaccination_record" };
    expect(syncOperationSchema.safeParse(bad).success).toBe(false);
  });

  it("re-validates the nested payload with the same rules as the form", () => {
    const bad = { ...ownerOp, payload: { ...ownerOp.payload, lastName: "" } };
    expect(syncOperationSchema.safeParse(bad).success).toBe(false);
  });
});

describe("syncRequestSchema", () => {
  const op = {
    clientOperationId: OP_ID,
    entity: "owner_draft" as const,
    capturedAt: 0,
    payload: {
      firstName: "Ana",
      middleName: "",
      lastName: "Reyes",
      contactNumber: "",
      email: "",
      addressLine: "",
      barangayId: "",
    },
  };

  it("rejects an empty batch", () => {
    expect(syncRequestSchema.safeParse({ operations: [] }).success).toBe(false);
  });

  it("bounds the batch so one device cannot post an unbounded payload", () => {
    const tooMany = { operations: Array.from({ length: 51 }, () => op) };
    expect(syncRequestSchema.safeParse(tooMany).success).toBe(false);
  });

  it("accepts a batch at the limit", () => {
    const atLimit = { operations: Array.from({ length: 50 }, () => op) };
    expect(syncRequestSchema.safeParse(atLimit).success).toBe(true);
  });
});

describe("offline scan and receipt lookup contracts", () => {
  const scan = {
    clientOperationId: OP_ID,
    entity: "scan_event",
    capturedAt: 1_756_000_000_000,
    payload: { method: "nfc", outcome: "unresolved_offline" },
  };

  it("accepts a minimal NFC scan log", () => {
    expect(syncOperationSchema.parse(scan)).toEqual(scan);
  });

  it.each(["tagId", "token", "hash", "petId", "coordinates", "notes"])(
    "rejects prohibited scan payload field %s",
    (field) => {
      expect(
        syncOperationSchema.safeParse({
          ...scan,
          payload: { ...scan.payload, [field]: "ignored?" },
        }).success,
      ).toBe(false);
    },
  );

  it("validates only the envelope before individual operations", () => {
    const mixed = { operations: [scan, null, { entity: "unknown" }] };
    expect(syncRequestSchema.parse(mixed)).toEqual(mixed);
  });

  it("bounds and validates the receipt lookup IDs", () => {
    expect(syncReceiptRequestSchema.safeParse({ clientOperationIds: [OP_ID] }).success).toBe(true);
    expect(syncReceiptRequestSchema.safeParse({ clientOperationIds: ["not-a-uuid"] }).success).toBe(
      false,
    );
    expect(
      syncReceiptRequestSchema.safeParse({ clientOperationIds: Array(51).fill(OP_ID) }).success,
    ).toBe(false);
  });
});
describe("phase 2 sync payloads", () => {
  const operation = { clientOperationId: OP_ID, capturedAt: 0, baseVersion: 1 };
  it("normalizes explicit clears without sending omitted fields", () => {
    const result = syncOperationSchema.parse({
      ...operation,
      entity: "owner_update",
      ownerId: OP_ID,
      payload: { middleName: "  " },
    });
    expect(result.payload).toEqual({ middleName: null });
  });
  it("allows an empty archive payload", () => {
    expect(
      syncOperationSchema.safeParse({
        ...operation,
        entity: "pet_archive",
        petId: OP_ID,
        payload: {},
      }).success,
    ).toBe(true);
  });
  it.each([
    { entity: "owner_update", ownerId: OP_ID, payload: {} },
    { entity: "owner_update", ownerId: OP_ID, payload: { contactNumber: null } },
    { entity: "pet_update", petId: OP_ID, payload: { ownerId: OP_ID } },
    { entity: "pet_update", petId: OP_ID, payload: { birthDate: null } },
    { entity: "pet_update", petId: OP_ID, payload: { name: "  " } },
    { entity: "pet_update", petId: OP_ID, baseVersion: 0, payload: { name: "Animal" } },
    { entity: "pet_update", petId: "local", payload: { name: "Animal" } },
    { entity: "pet_archive", petId: OP_ID, payload: { reason: "x".repeat(501) } },
  ])("rejects an invalid or uneditable field in %#", (fields) => {
    expect(syncOperationSchema.safeParse({ ...operation, ...fields }).success).toBe(false);
  });
  it("accepts only a lowercase digest on an unresolved NFC scan", () => {
    const scan = { clientOperationId: OP_ID, capturedAt: 0, entity: "scan_event" };
    for (const [outcome, digest, allowed] of [
      ["unresolved_offline", "ab".repeat(32), true],
      ["unresolved_offline", "AB".repeat(32), false],
      ["unresolved_offline", "ab".repeat(16), false],
      ["malformed", "ab".repeat(32), false],
      ["malformed", undefined, true],
    ] as const) {
      expect(
        syncOperationSchema.safeParse({
          ...scan,
          payload: { method: "nfc", outcome, ...(digest ? { tokenDigest: digest } : {}) },
        }).success,
      ).toBe(allowed);
    }
  });
});
