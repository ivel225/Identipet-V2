import { describe, expect, it, vi, beforeEach } from "vitest";

/**
 * Which way the limiter fails, and why the two directions are opposite.
 *
 * Moving the windows out of process memory (deployment checklist item 14)
 * replaced a `Map` that could not fail with an RPC that can. So a question that
 * did not exist before now has to be answered on every request: when the
 * database will not answer, is the caller allowed through?
 *
 * Both answers are wrong in general, so it is split on the KIND of failure:
 *
 *   * a MISSING function means a deployment that never ran the migration. Fail
 *     open there and every limiter is silently switched off while the rest of
 *     the application works perfectly — the quiet failure this whole item
 *     exists to prevent, and one nobody notices until it is being abused. So
 *     that fails CLOSED, loudly, on the first request.
 *
 *   * anything ELSE is the database having a bad moment. Every endpoint behind
 *     these limiters reads the same PostgreSQL and GoTrue is backed by it too,
 *     so a database that cannot answer this RPC cannot serve the request
 *     either: refusing first would only change the error message, while a
 *     transient blip refusing every scan stops field staff working at a
 *     doorstep for a reason that has nothing to do with them.
 *
 * The client is mocked and nothing else is. The fault is the ANSWER, and there
 * is no way to make a healthy PostgreSQL return a schema-cache miss on demand
 * without building a fault-injection path into shipping code — a worse thing to
 * own than this test. What is under test is the decision this module makes
 * about that answer, which is the code that ships.
 */

const rpc = vi.hoisted(() => ({ answer: null as unknown, calls: [] as string[] }));

vi.mock("server-only", () => ({}));

// The database path is only taken in Supabase mode; fixtures keeps its Map.
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "supabase", DEV_SESSION_ENABLED: false }));

vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: async (name: string) => {
      rpc.calls.push(name);
      return rpc.answer;
    },
  }),
}));

const { spendRateLimit, peekRateLimit } = await import("@/lib/rate-limit/limiter");

beforeEach(() => {
  rpc.calls = [];
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("when the limiter is not installed in the database", () => {
  it("refuses rather than quietly allowing everything", async () => {
    /*
      PGRST202 is PostgREST failing to find the function in its schema cache,
      which in practice means the migration did not run. Allowing here would
      leave a deployment with no rate limiting at all and no symptom.
    */
    rpc.answer = {
      data: null,
      error: { code: "PGRST202", message: "Could not find the function" },
    };

    await expect(spendRateLimit("scan", "p-1")).rejects.toThrow(/not installed/i);
  });

  it("names the migration to apply, not just the failure", async () => {
    // Whoever sees this is looking at a deployment that boots and then refuses
    // every request. The message has to say what to do about it.
    rpc.answer = { data: null, error: { code: "42883", message: "function does not exist" } };

    await expect(spendRateLimit("scan", "p-1")).rejects.toThrow(/rate_limit_shared_store/);
  });

  it("refuses on the peek path too, not only when spending", async () => {
    // Sign-in consults before it spends. If only the spend path failed closed,
    // a missing migration would leave sign-in unlimited — the one budget the
    // checklist singled out as mattering most.
    rpc.answer = {
      data: null,
      error: { code: "PGRST202", message: "Could not find the function" },
    };

    await expect(peekRateLimit("signin", "ana@example.test")).rejects.toThrow(/not installed/i);
  });
});

describe("when the database has a bad moment", () => {
  it("allows, because the request behind it would fail anyway", async () => {
    rpc.answer = { data: null, error: { code: "57014", message: "canceling statement due to..." } };

    expect((await spendRateLimit("scan", "p-1")).allowed).toBe(true);
  });

  it("says so in the log rather than swallowing it", async () => {
    /*
      Failing open is the right trade and it is still a fault. Without a line
      here, a database that has been rejecting these calls for a week looks
      exactly like one that has not.
    */
    rpc.answer = { data: null, error: { code: "57014", message: "canceling statement" } };

    await spendRateLimit("scan", "p-1");

    expect(console.error).toHaveBeenCalled();
  });

  it("treats an empty answer as a fault, and still allows", async () => {
    // A 200 with no row is not a decision. Refusing on it would turn a
    // malformed reply into an outage.
    rpc.answer = { data: [], error: null };

    expect((await spendRateLimit("scan", "p-1")).allowed).toBe(true);
  });
});

describe("when the database answers properly", () => {
  it("passes the refusal through, rather than allowing", async () => {
    /*
      The other end. A module that allowed on every path would satisfy the
      transient cases above and never limit anything.
    */
    rpc.answer = {
      data: [{ allowed: false, retry_after_seconds: 42, remaining: 0, is_first_refusal: true }],
      error: null,
    };

    const verdict = await spendRateLimit("scan", "p-1");

    expect(verdict.allowed).toBe(false);
    expect(verdict.retryAfterSeconds).toBe(42);
    expect(verdict.isFirstRefusalInWindow).toBe(true);
  });

  it("asks the session-keyed function for a staff bucket", async () => {
    // `rate_limit_consume` derives the key from auth.uid(). Asking the wrong
    // function would either take a key from the caller or land in the sign-in
    // namespace.
    rpc.answer = {
      data: [{ allowed: true, retry_after_seconds: 0, remaining: 59, is_first_refusal: false }],
      error: null,
    };

    await spendRateLimit("scan", "p-1");

    expect(rpc.calls).toEqual(["rate_limit_consume"]);
  });

  it("asks the digest-keyed function for sign-in", async () => {
    // There is no session at sign-in, so the key cannot come from auth.uid().
    // `rate_limit_signin` is confined to its own namespace for that reason.
    rpc.answer = {
      data: [{ allowed: true, retry_after_seconds: 0, remaining: 9, is_first_refusal: false }],
      error: null,
    };

    await peekRateLimit("signin", "ana@example.test");

    expect(rpc.calls).toEqual(["rate_limit_signin"]);
  });
});
