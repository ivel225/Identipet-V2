import { describe, expect, it, vi } from "vitest";
import type { SyncOperationOutcome } from "@identipet/domain";

/**
 * The difference between "retry this" and "give up on this", for field capture.
 *
 * The outbox on the handset treats these two answers very differently, and it
 * has to: `failed` is backed off and sent again, `rejected` is terminal and
 * stops being retried for ever. So the word this function chooses decides
 * whether a household recorded at a doorstep survives a bad minute in the
 * database or is dropped permanently — and the household has gone back indoors,
 * so nobody can reproduce it.
 *
 * Which makes the transient path the one worth being sure about, and it was
 * unreachable from the suite: every database test runs against a database that
 * works. The same hole as `failing-closed.test.ts`, in the one place where the
 * cost of guessing wrong is somebody's whole afternoon of work.
 *
 * ## Why the client is mocked and nothing else is
 *
 * The fault is the input, and there is no way to make a healthy PostgreSQL
 * return an error on demand without building a fault-injection path into
 * shipping code — a worse thing to own than this test. What is under test is
 * the decision this module makes about that answer, which is the code that
 * ships.
 */

const rpc = vi.hoisted(() => ({ answer: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc: async () => rpc.answer }),
}));

const { applyOperation } = await import("@/lib/sync/apply.supabase");

/**
 * The reason an outcome carries, if its variant has one.
 *
 * `reason` lives only on `failed` and `rejected`; `applied` and `duplicate`
 * carry an `entityId` instead. Reaching through the union without narrowing
 * type-errors — and vitest does not typecheck, so the first version of this
 * file passed while being wrong, and the mutation harness reported BROKEN on a
 * mutation of the SOURCE because of a fault in the TEST. Worth the helper.
 */
function reasonOf(outcome: SyncOperationOutcome): string | undefined {
  return outcome.status === "failed" || outcome.status === "rejected" ? outcome.reason : undefined;
}

const VIEWER = { id: "p-1", role: "field_personnel" as const, active: true };

const OPERATION = {
  clientOperationId: "11111111-1111-4111-8111-111111111111",
  entity: "owner_draft" as const,
  capturedAt: 1_756_000_000_000,
  payload: {
    firstName: "Transient",
    middleName: "",
    lastName: "Household",
    contactNumber: "",
    email: "",
    addressLine: "",
    barangayId: "",
  },
};

describe("a database error while applying a queued operation", () => {
  it("is reported as failed, which the device retries", async () => {
    /*
      NOT rejected. `rejected` is terminal on the handset — the item stops
      being retried and the capture is gone. The function is one transaction,
      so nothing was committed and retrying will actually run; reporting it as
      a refusal would throw away work over a fault that had already healed.
    */
    rpc.answer = { data: null, error: { message: "deadlock detected" } };

    const outcome = await applyOperation(OPERATION, VIEWER);

    expect(outcome).toMatchObject({ status: "failed", reasonCode: "server_error" });
    expect(outcome.clientOperationId).toBe(OPERATION.clientOperationId);
  });

  it("does not pass the database's own words to somebody holding a phone", async () => {
    // "deadlock detected" in a barangay is noise that reads as a fault the
    // person could have caused. The reason says what happens next instead.
    rpc.answer = { data: null, error: { message: "deadlock detected" } };

    const outcome = await applyOperation(OPERATION, VIEWER);

    expect(reasonOf(outcome)).not.toContain("deadlock");
    expect(reasonOf(outcome)).toMatch(/retried/i);
  });

  it("treats an empty answer as failed too, not as success", async () => {
    // A 200 with no row is not a refusal and not an application. Anything
    // else here would either drop the capture or report an id that does not
    // exist.
    rpc.answer = { data: [], error: null };

    expect((await applyOperation(OPERATION, VIEWER)).status).toBe("failed");
  });

  it("treats an applied row with no id as failed", async () => {
    // The function returns an id with every applied and duplicate row, so
    // this should be unreachable — which is exactly why it must not be
    // reported as applied. An outcome carrying no entity id would leave a
    // queued photograph with nothing to attach itself to.
    rpc.answer = { data: [{ status: "applied", entity_id: null, reason: null }], error: null };

    expect((await applyOperation(OPERATION, VIEWER)).status).toBe("failed");
  });
});

describe("a refusal from the database", () => {
  it("is terminal, and keeps the reason the database gave", async () => {
    /*
      The other half. A payload the register will never accept has to STOP
      being retried, and the reason has to survive — this one is meant for a
      person to act on ("no valid scan of this household"), unlike a deadlock.
      A guard that called everything transient would loop for ever on
      something that can never succeed.
    */
    rpc.answer = {
      data: [
        {
          status: "rejected",
          entity_id: null,
          reason: "No valid scan of this household in the last hour.",
        },
      ],
      error: null,
    };

    const outcome = await applyOperation(OPERATION, VIEWER);

    expect(outcome.status).toBe("rejected");
    expect(reasonOf(outcome)).toContain("No valid scan");
  });
});

describe("an operation that lands", () => {
  it("comes back applied, with the id the register created", async () => {
    // A guard that reported everything as failed would pass every test above
    // and never drain a queue.
    rpc.answer = {
      data: [
        {
          status: "applied",
          entity_id: "c0000000-0000-4000-8000-000000000009",
          persisted_at: "2026-11-23T12:00:00.123456+00:00",
          reason: null,
        },
      ],
      error: null,
    };

    const outcome = await applyOperation(OPERATION, VIEWER);

    expect(outcome.status).toBe("applied");
    expect(
      outcome.status === "applied" || outcome.status === "duplicate" ? outcome.entityId : null,
    ).toBe("c0000000-0000-4000-8000-000000000009");
  });

  it("reports a replay as duplicate, with the same id", async () => {
    // Idempotency as the device sees it: a replayed batch settles rather than
    // creating a second household.
    rpc.answer = {
      data: [
        {
          status: "duplicate",
          entity_id: "c0000000-0000-4000-8000-000000000009",
          persisted_at: "2026-11-23T12:00:00.123456+00:00",
          reason: null,
        },
      ],
      error: null,
    };

    const outcome = await applyOperation(OPERATION, VIEWER);

    expect(outcome).toMatchObject({
      status: "duplicate",
      persistedAt: "2026-11-23T12:00:00.123456Z",
      profileId: VIEWER.id,
    });
    expect(
      outcome.status === "applied" || outcome.status === "duplicate" ? outcome.entityId : null,
    ).toBe("c0000000-0000-4000-8000-000000000009");
  });
});
