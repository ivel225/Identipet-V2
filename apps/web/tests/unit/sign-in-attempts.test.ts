import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The sign-in budget, shared by both doors.
 *
 * There are two ways to present a password: the browser's `signIn` Server
 * Action and `POST /api/auth/token`. A limiter owned by either is not a limit,
 * it is a preference — and for a while that is what this was, with the device
 * route counting attempts and the web form counting nothing.
 */

vi.mock("server-only", () => ({}));

const { mayAttemptSignIn, recordFailedSignIn } = await import("@/lib/auth/attempts");

const NOW = 1_700_000_000_000;
let seq = 0;

/** A fresh address per test, since the budget is module state keyed by email. */
function address() {
  seq += 1;
  return `person${seq}@cdo.gov.ph`;
}

beforeEach(() => {
  seq += 1000;
});

describe("what the budget counts", () => {
  it("allows an attempt when nothing has failed", async () => {
    expect((await mayAttemptSignIn(address(), NOW)).allowed).toBe(true);
  });

  /*
    Successes cost nothing. A shared field phone is signed in and out through a
    shift, and charging every attempt would exhaust the allowance through
    correct use — refusing somebody at a doorstep for no reason.
  */
  it("is untouched by consulting it, however often", async () => {
    const email = address();
    for (let i = 0; i < 100; i += 1)
      expect((await mayAttemptSignIn(email, NOW)).allowed).toBe(true);
  });

  it("closes after ten failures and reports when to retry", async () => {
    const email = address();
    for (let i = 0; i < 10; i += 1) await recordFailedSignIn(email, NOW);

    const decision = await mayAttemptSignIn(email, NOW);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("reopens once the window has passed", async () => {
    const email = address();
    for (let i = 0; i < 10; i += 1) await recordFailedSignIn(email, NOW);

    expect((await mayAttemptSignIn(email, NOW + 5 * 60_000 + 1)).allowed).toBe(true);
  });
});

describe("the property that makes it a limit rather than a preference", () => {
  /*
    Failures charged through one door must close the other. Both call these two
    functions, so this is the module-level fact that guarantees it: there is
    one budget, not one per caller.
  */
  it("spends one budget however the failures arrive", async () => {
    const email = address();

    // Five "from the web form", five "from the field app" — same functions,
    // because both doors call exactly these.
    for (let i = 0; i < 5; i += 1) await recordFailedSignIn(email, NOW);
    expect((await mayAttemptSignIn(email, NOW)).allowed).toBe(true);

    for (let i = 0; i < 5; i += 1) await recordFailedSignIn(email, NOW);
    expect((await mayAttemptSignIn(email, NOW)).allowed).toBe(false);
  });

  /*
    Addresses compare case-insensitively, so the budget must too — otherwise
    `Ana@…` and `ana@…` are separate budgets for one account and the limit
    multiplies by however many casings somebody tries.
  */
  it("treats casing and surrounding space as the same account", async () => {
    const email = address();
    for (let i = 0; i < 10; i += 1) await recordFailedSignIn(email.toUpperCase(), NOW);

    expect((await mayAttemptSignIn(email, NOW)).allowed).toBe(false);
    expect((await mayAttemptSignIn(`  ${email}  `, NOW)).allowed).toBe(false);
  });

  it("does not close one account because another was attacked", async () => {
    const victim = address();
    const other = address();

    for (let i = 0; i < 10; i += 1) await recordFailedSignIn(victim, NOW);

    expect((await mayAttemptSignIn(victim, NOW)).allowed).toBe(false);
    expect((await mayAttemptSignIn(other, NOW)).allowed).toBe(true);
  });
});
