import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * What happens when a change lands and its audit entry does not.
 *
 * This path had never been executed. Every database test runs against a
 * database that works, so `record_audit` always succeeded and the branch below
 * it was reached by nothing — which is how it came to carry a comment claiming
 * a safety it did not have.
 *
 * The claim was that throwing "puts the Server Action into its error path and
 * the person sees a refusal, which is recoverable". It does not. The write and
 * the audit entry are separate round trips, so by the time this runs the
 * household exists. Nothing catches the throw, it reaches Next's error
 * boundary, and the operator sees a generic failure for an operation that
 * SUCCEEDED — and does it again.
 *
 * The audit gap happens either way. The duplicate happens only if we mislead
 * the operator. So the gap is made recoverable by hand and the operation is
 * reported honestly.
 */

const rpc = vi.hoisted(() => ({ answer: null as unknown, calls: 0 }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async () => {
      rpc.calls += 1;
      return rpc.answer;
    },
  }),
}));

const { record } = await import("@/lib/audit/record.supabase");

const CHANGE = {
  action: "owner.created" as const,
  entityTable: "owners",
  entityId: "c0000000-0000-4000-8000-000000000009",
  reason: null,
  changes: [{ field: "lastName", before: null, after: "Vergara" }],
};

function logged(): string {
  const calls = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls;
  return calls.map((c) => c.map(String).join(" ")).join("\n");
}

beforeEach(() => {
  rpc.calls = 0;
  // Re-spied AND cleared: a spy installed in a previous test keeps its calls,
  // which would make "says nothing at all" pass or fail on test order.
  vi.spyOn(console, "error")
    .mockClear()
    .mockImplementation(() => {});
});

describe("when the audit entry cannot be written", () => {
  it("does not report failure for a change that succeeded", async () => {
    /*
      The whole point. Throwing here reaches the error boundary, the operator
      retries, and a second household is registered — data that then has to be
      found, archived and merged. The gap was going to exist either way.
    */
    rpc.answer = { data: null, error: { message: "deadlock detected" } };

    await expect(record(CHANGE)).resolves.toBeUndefined();
  });

  it("says loudly that a change went unrecorded", async () => {
    // Silence would be the other failure: an unexplained edit nobody can even
    // discover, in a register whose whole purpose is to be auditable.
    rpc.answer = { data: null, error: { message: "deadlock detected" } };

    await record(CHANGE);

    expect(logged()).toContain("AUDIT-GAP");
  });

  it("logs enough to re-enter the entry by hand", async () => {
    /*
      A marker saying "something failed" leaves whoever investigates an edit
      six months later with nothing to reconstruct. The whole intended entry
      goes to the log — what changed, on which row, and why the write failed.
    */
    rpc.answer = { data: null, error: { message: "deadlock detected" } };

    await record(CHANGE);
    const line = logged();

    expect(line).toContain("owner.created");
    expect(line).toContain(CHANGE.entityId);
    expect(line).toContain("Vergara");
    expect(line).toContain("deadlock detected");
  });

  it("does not write a second entry by retrying", async () => {
    /*
      `record_audit` has no idempotency key, so a retry after a lost response
      records the same change twice. An audit trail that occasionally
      double-reports an edit is a worse thing to hand somebody investigating one
      than a gap they can see in the log.
    */
    rpc.answer = { data: null, error: { message: "deadlock detected" } };

    await record(CHANGE);

    expect(rpc.calls).toBe(1);
  });
});

describe("when the audit entry is written", () => {
  it("says nothing at all", async () => {
    // A module that logged on every write would bury the one line that matters.
    rpc.answer = { data: null, error: null };

    await record(CHANGE);

    expect(logged()).toBe("");
  });
});
