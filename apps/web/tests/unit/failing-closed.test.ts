import { describe, expect, it, vi } from "vitest";

/**
 * What happens when the database answers with an error.
 *
 * Two guards in this system exist entirely for that moment, and both were
 * unreachable from the suite: every end-to-end test runs against a database
 * that works, so no test describes the one condition these were written for.
 * The mutation harness reported both as SURVIVED — swallow the audit failure,
 * fail the device check open, and nothing anywhere notices.
 *
 * They are opposite decisions, deliberately, and each is right in its own
 * direction:
 *
 *   * A failed AUDIT write throws. Every caller has just changed a record or
 *     is about to; if the change lands and the entry does not, the register
 *     holds an unexplained edit — the exact state the trail exists to make
 *     impossible, and undetectable afterwards, because a missing row leaves
 *     nothing behind. Throwing puts the action into its error path and somebody
 *     sees a refusal they can retry. A silent gap is permanent.
 *   * A failed DEVICE-TRUST check refuses. Failing open would mean a transient
 *     fault silently restores a revoked phone — a security control that stops
 *     working exactly when the system is unhealthy, which is when it is most
 *     likely to be needed. Failing closed signs somebody out, which is visible,
 *     recoverable, and something they report.
 *
 * ## Why this mocks the client and nothing else
 *
 * The fault is the input. There is no way to make a healthy PostgreSQL return
 * an error on demand without building a fault-injection path into shipping
 * code, which would be a worse thing to own than these tests. Everything above
 * the client — the decision each function makes about that error — is the code
 * that ships, and is what is being checked.
 */

const failing = {
  rpc: async () => ({ data: null, error: { message: "connection terminated unexpectedly" } }),
};
const healthy = {
  rpc: async () => ({ data: true, error: null }),
};

const client = vi.hoisted(() => ({ current: null as unknown }));
const cookie = vi.hoisted(() => ({ value: undefined as string | undefined }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => client.current }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (cookie.value ? { name, value: cookie.value } : undefined),
  }),
  headers: async () => new Headers(),
}));

const { record } = await import("@/lib/audit/record.supabase");
const { deviceIsTrusted } = await import("@/lib/session/device");

describe("a failed audit write", () => {
  it("throws rather than returning quietly", async () => {
    client.current = failing;

    await expect(
      record({ action: "owner.updated", entityTable: "owners", entityId: "o-1" }),
    ).rejects.toThrow(/recordAudit/);
  });

  it("names the action that could not be recorded", async () => {
    // The message has to say WHICH change went unrecorded. "An error occurred"
    // in a log leaves somebody reconciling a register against a paper day book
    // with nothing to search for.
    client.current = failing;

    await expect(
      record({ action: "tag.issued", entityTable: "nfc_tags", entityId: "t-1" }),
    ).rejects.toThrow(/tag\.issued/);
  });

  it("returns normally when the write succeeds", async () => {
    // The other half: a guard that always threw would pass both tests above
    // and stop the register working entirely.
    client.current = { rpc: async () => ({ data: null, error: null }) };

    await expect(
      record({ action: "owner.updated", entityTable: "owners", entityId: "o-1" }),
    ).resolves.toBeUndefined();
  });
});

describe("device trust when the check itself fails", () => {
  const A_DEVICE = "0f9c2b6a-1d3e-4a7b-9c8d-2e5f7a1b3c4d";

  it("treats the device as untrusted", async () => {
    cookie.value = A_DEVICE;
    client.current = failing;

    expect(await deviceIsTrusted()).toBe(false);
  });

  it("trusts it when the database says so", async () => {
    cookie.value = A_DEVICE;
    client.current = healthy;

    expect(await deviceIsTrusted()).toBe(true);
  });

  it("refuses it when the database says it was revoked", async () => {
    cookie.value = A_DEVICE;
    client.current = { rpc: async () => ({ data: false, error: null }) };

    expect(await deviceIsTrusted()).toBe(false);
  });

  it("does not refuse a browser that has never registered one", async () => {
    /*
      No cookie is not an untrusted device — it is somebody's first visit, and
      refusing it would buy nothing while breaking every new sign-in. The
      enforcement that matters is that a device which HAS been registered and
      then revoked stops working, which the case above covers.
    */
    cookie.value = undefined;
    client.current = failing;

    expect(await deviceIsTrusted()).toBe(true);
  });
});
