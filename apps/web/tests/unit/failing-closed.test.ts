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
 *   * A failed AUDIT write reports the change honestly and logs the entry it
 *     could not write. This is the one that CHANGED, and the reason is worth
 *     keeping. It used to throw, on the argument reproduced here for years:
 *     "throwing puts the action into its error path and somebody sees a refusal
 *     they can retry". That was wrong on a fact. The write and the audit entry
 *     are separate round trips — most writes are direct PostgREST table
 *     operations, not functions — so by the time this runs the row EXISTS.
 *     Nothing catches the throw, so the operator saw a generic failure for an
 *     operation that had succeeded, and the natural response to that is to do
 *     it again: one transient fault, one duplicate household. The gap happened
 *     in either branch; the duplicate happened only because we misled them. See
 *     `audit-gap.test.ts`, which owns that decision now.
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
  it("does not report a change that succeeded as failed", async () => {
    /*
      Moved here from a `rejects.toThrow`. The row is already committed by this
      point, so a thrown error reports a lie and invites the retry that creates
      a second household. `audit-gap.test.ts` covers the rest of this decision,
      including the half that must stay loud.
    */
    client.current = failing;

    await expect(
      record({ action: "owner.updated", entityTable: "owners", entityId: "o-1" }),
    ).resolves.toBeUndefined();
  });

  it("returns normally when the write succeeds", async () => {
    // The other half: a guard that reported a problem either way would tell
    // nobody anything.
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
