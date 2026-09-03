import { describe, expect, it } from "vitest";
import {
  MAX_SYNC_OPERATIONS_PER_REQUEST,
  SCAN_RATE_LIMIT,
  SYNC_RATE_LIMIT,
  SlidingWindowRateLimiter,
} from "@identipet/domain";

/**
 * The scan rate limiter.
 *
 * Time is passed in rather than read, so every case below states elapsed time
 * directly. A test that had to sleep for a minute to check a one-minute window
 * is a test somebody eventually deletes, and then the limiter is uncovered.
 */

const T0 = 1_700_000_000_000; // Any fixed instant. Nothing here reads a clock.

function limiter(limit = 3, windowMs = 1000) {
  return new SlidingWindowRateLimiter({ limit, windowMs });
}

describe("staying inside the budget", () => {
  it("allows requests up to the limit", () => {
    const rl = limiter(3);
    expect(rl.check("a", T0).allowed).toBe(true);
    expect(rl.check("a", T0 + 1).allowed).toBe(true);
    expect(rl.check("a", T0 + 2).allowed).toBe(true);
  });

  it("counts down the remaining allowance", () => {
    const rl = limiter(3);
    expect(rl.check("a", T0).remaining).toBe(2);
    expect(rl.check("a", T0 + 1).remaining).toBe(1);
    expect(rl.check("a", T0 + 2).remaining).toBe(0);
  });

  it("refuses the request after the limit", () => {
    const rl = limiter(3);
    for (let i = 0; i < 3; i += 1) rl.check("a", T0 + i);
    expect(rl.check("a", T0 + 3).allowed).toBe(false);
  });
});

describe("one caller cannot spend another's budget", () => {
  it("keeps a separate window per key", () => {
    const rl = limiter(2);
    rl.check("officer-a", T0);
    rl.check("officer-a", T0 + 1);
    expect(rl.check("officer-a", T0 + 2).allowed).toBe(false);

    /*
      The reason the budget is per staff member rather than global: a global
      limit lets one misbehaving handset deny the service to every other
      officer in the field, which turns an abuse problem into an outage.
    */
    expect(rl.check("officer-b", T0 + 2).allowed).toBe(true);
  });
});

describe("the window slides", () => {
  it("frees a slot once the oldest request ages out", () => {
    const rl = limiter(2, 1000);
    rl.check("a", T0); // ages out at T0 + 1000
    rl.check("a", T0 + 500);
    expect(rl.check("a", T0 + 900).allowed).toBe(false);

    // One millisecond past the first hit's expiry, exactly one slot is free.
    expect(rl.check("a", T0 + 1001).allowed).toBe(true);
    expect(rl.check("a", T0 + 1002).allowed).toBe(false);
  });

  it("does not hand out a double allowance across a boundary", () => {
    /*
      This is the whole reason for a sliding window over a fixed one. With a
      fixed window resetting every second, a caller sends its full allowance at
      the end of one window and again at the start of the next — double the
      limit in a moment, straddling the boundary. Here the early requests are
      still inside the window and still counted.
    */
    const rl = limiter(3, 1000);
    for (const at of [T0 + 900, T0 + 950, T0 + 990]) {
      expect(rl.check("a", at).allowed).toBe(true);
    }
    for (const at of [T0 + 1010, T0 + 1050, T0 + 1090]) {
      expect(rl.check("a", at).allowed).toBe(false);
    }
  });
});

describe("what a refused caller is told", () => {
  it("reports whole seconds until the oldest hit expires, rounded up", () => {
    const rl = limiter(1, 60_000);
    rl.check("a", T0);

    /*
      Rounded UP. Rounding down produces a number that is still refused when
      the client obeys it, which reads to that client as a broken limiter.
    */
    const refused = rl.check("a", T0 + 59_500);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(1);
  });

  it("never advertises a retry of zero seconds", () => {
    // A `Retry-After: 0` invites an immediate retry that is refused again.
    const rl = limiter(1, 1000);
    rl.check("a", T0);
    expect(rl.check("a", T0 + 999).retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it("does not extend the window when a refused caller retries", () => {
    /*
      A refused request must not be recorded. If it were, every polite retry
      would push the window forward and a client obeying Retry-After could lock
      itself out indefinitely — punished precisely for complying.
    */
    const rl = limiter(1, 1000);
    rl.check("a", T0);
    for (let at = T0 + 100; at < T0 + 1000; at += 100) rl.check("a", at);

    expect(rl.check("a", T0 + 1001).allowed).toBe(true);
  });
});

describe("a flood is auditable without flooding the audit", () => {
  it("reports only the first refusal in a window", () => {
    const rl = limiter(1, 1000);
    rl.check("a", T0);

    const first = rl.check("a", T0 + 10);
    expect(first.allowed).toBe(false);
    expect(first.isFirstRefusalInWindow, "the first refusal must be recordable").toBe(true);

    /*
      Every refusal after it is silent. Recording them all would hand the
      caller the outcome the limit exists to prevent: an audit trail too noisy
      to read.
    */
    for (let at = T0 + 20; at < T0 + 1000; at += 10) {
      expect(rl.check("a", at).isFirstRefusalInWindow).toBe(false);
    }
  });

  it("reports again in the next window, so a sustained flood keeps leaving a trail", () => {
    /*
      The opposite failure to the one above. If a refusal were reported once
      and never again, a device could hammer the register for hours and leave a
      single row dated at the start — which reads as a blip rather than an
      ongoing attack.
    */
    const rl = limiter(2, 1000);

    /*
      The flood has to be CONTINUOUS for the caller to stay refused. Sending
      one request per window instead lets the earlier hits expire, and the
      caller is simply allowed again — which is the limiter working, not the
      reporting rule, and was the mistake in the first version of this test.
    */
    let reported = 0;
    for (let ms = 0; ms < 3000; ms += 50) {
      if (rl.check("a", T0 + ms).isFirstRefusalInWindow) reported += 1;
    }

    // Three seconds of flooding across a one-second window: a report roughly
    // every window, not one for the whole episode and not one per request.
    expect(reported).toBeGreaterThanOrEqual(2);
    expect(reported).toBeLessThanOrEqual(4);
  });

  it("never marks an allowed request as a refusal", () => {
    const rl = limiter(3);
    for (let i = 0; i < 3; i += 1) {
      expect(rl.check("a", T0 + i).isFirstRefusalInWindow).toBe(false);
    }
  });

  it("bounds an hour of flooding to roughly one row a minute", () => {
    const rl = new SlidingWindowRateLimiter(SCAN_RATE_LIMIT);
    let reported = 0;
    // Ten requests a second for an hour: 36,000 refusals.
    for (let ms = 0; ms < 3_600_000; ms += 100) {
      if (rl.check("rogue", T0 + ms).isFirstRefusalInWindow) reported += 1;
    }
    // One window is a minute, so an hour of continuous flooding is ~60 rows,
    // not 36,000. The bound is what matters, not the exact figure.
    expect(reported).toBeLessThanOrEqual(61);
    expect(reported, "a sustained flood must still leave a trail").toBeGreaterThan(50);
  });
});

describe("the key table cannot grow without bound", () => {
  it("evicts once past its cap", () => {
    /*
      An unbounded Map keyed by whatever a caller supplies is a memory leak
      with a remote trigger. The cap is a safety valve, and dropping a key is
      fail-open for that caller — the right trade, since the alternative is
      refusing legitimate staff because a flood filled the table.
    */
    const rl = new SlidingWindowRateLimiter({ limit: 5, windowMs: 1000, maxKeys: 50 });
    for (let i = 0; i < 500; i += 1) rl.check(`key-${i}`, T0 + i);

    expect(rl.size).toBeLessThanOrEqual(50);
  });

  it("keeps the recent caller's window intact while evicting", () => {
    const rl = new SlidingWindowRateLimiter({ limit: 2, windowMs: 100_000, maxKeys: 20 });
    rl.check("busy", T0);
    rl.check("busy", T0 + 1);
    for (let i = 0; i < 100; i += 1) rl.check(`noise-${i}`, T0 + 2 + i);

    // "busy" is still inside its window and has spent its allowance, so it
    // must still be refused — eviction must not silently reset a live counter.
    expect(rl.check("busy", T0 + 200).allowed).toBe(false);
  });
});

describe("the configured scan budget", () => {
  it("is generous for a person and restrictive for a script", () => {
    // Someone scanning collars works at roughly one tag every three to five
    // seconds including handling the animal. A sustained one per second is not
    // something a clinic does, so this must not interrupt real work.
    expect(SCAN_RATE_LIMIT.limit).toBeGreaterThanOrEqual(30);
    expect(SCAN_RATE_LIMIT.windowMs).toBe(60_000);
  });

  it("lets a realistic burst of field scanning through untouched", () => {
    const rl = new SlidingWindowRateLimiter(SCAN_RATE_LIMIT);
    // Twenty animals, one every three seconds — a busy hour at a clinic.
    for (let i = 0; i < 20; i += 1) {
      expect(rl.check("officer", T0 + i * 3000).allowed, `scan ${i + 1} was refused`).toBe(true);
    }
  });

  it("stops an automated caller inside the first second", () => {
    const rl = new SlidingWindowRateLimiter(SCAN_RATE_LIMIT);
    let allowed = 0;
    for (let i = 0; i < 1000; i += 1) if (rl.check("script", T0 + i).allowed) allowed += 1;
    expect(allowed).toBe(SCAN_RATE_LIMIT.limit);
  });
});

describe("spending a budget in units other than requests", () => {
  it("charges the stated cost against the window", () => {
    const rl = limiter(10, 1000);
    expect(rl.check("a", T0, 4).remaining).toBe(6);
    expect(rl.check("a", T0 + 1, 6).remaining).toBe(0);
    expect(rl.check("a", T0 + 2, 1).allowed).toBe(false);
  });

  it("refuses a batch that does not fit rather than partly admitting it", () => {
    /*
      All or nothing. Admitting part of a batch would mean the caller's
      operations were split across a refusal, and the sync endpoint has no way
      to express "these thirty applied, those twenty were rate limited" that
      the outbox could act on without risking duplicates.
    */
    const rl = limiter(10, 1000);
    rl.check("a", T0, 8);
    expect(rl.check("a", T0 + 1, 5).allowed).toBe(false);
    // And the refusal did not consume the remaining allowance.
    expect(rl.check("a", T0 + 2, 2).allowed).toBe(true);
  });

  it("gives a usable retry when the cost exceeds the whole limit", () => {
    /*
      A cost larger than the limit can never be admitted, so the caller is
      asking for something no amount of waiting grants. Reading the oldest hit
      from an empty window produced NaN here, and a NaN Retry-After is a header
      no client can obey.
    */
    const rl = limiter(5, 1000);
    const refused = rl.check("a", T0, 99);
    expect(refused.allowed).toBe(false);
    expect(Number.isFinite(refused.retryAfterSeconds)).toBe(true);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("defaults to one, so the scan endpoint is unaffected", () => {
    const rl = limiter(2, 1000);
    expect(rl.check("a", T0).remaining).toBe(1);
  });
});

describe("the configured sync budget", () => {
  it("can afford a full permitted batch", () => {
    /*
      The invariant that keeps the two numbers honest. If the per-request cap
      ever exceeded the budget, a caller sending a legal batch would be refused
      every time and its queue would never drain — the outbox would retry
      forever and the captured households would sit on the handset.
    */
    expect(MAX_SYNC_OPERATIONS_PER_REQUEST).toBeLessThan(SYNC_RATE_LIMIT.limit);
  });

  it("drains a hard day in the field in one uninterrupted burst", () => {
    // Fifty households, a hundred animals, fifty locations: about two hundred
    // operations, arriving as full batches the moment a handset reconnects.
    const rl = new SlidingWindowRateLimiter(SYNC_RATE_LIMIT);
    let sent = 0;
    for (let i = 0; sent < 200; i += 1) {
      const batch = Math.min(MAX_SYNC_OPERATIONS_PER_REQUEST, 200 - sent);
      expect(rl.check("officer", T0 + i, batch).allowed, "a day's queue was refused").toBe(true);
      sent += batch;
    }
  });

  it("holds an abusive caller to the budget rather than to its own pace", () => {
    const rl = new SlidingWindowRateLimiter(SYNC_RATE_LIMIT);
    let admitted = 0;
    for (let i = 0; i < 1000; i += 1) {
      if (rl.check("script", T0 + i, MAX_SYNC_OPERATIONS_PER_REQUEST).allowed) {
        admitted += MAX_SYNC_OPERATIONS_PER_REQUEST;
      }
    }
    expect(admitted).toBe(SYNC_RATE_LIMIT.limit);
  });
});

describe("misconfiguration is refused loudly", () => {
  it("rejects a limit below one", () => {
    // A limit of zero would refuse every request including the first, which
    // is an outage wearing a rate limiter's clothes.
    expect(() => new SlidingWindowRateLimiter({ limit: 0, windowMs: 1000 })).toThrow(RangeError);
  });

  it("rejects a non-positive window", () => {
    expect(() => new SlidingWindowRateLimiter({ limit: 5, windowMs: 0 })).toThrow(RangeError);
  });
});

/**
 * `peek`, for budgets spent by failures rather than by attempts.
 *
 * Sign-in is the case. Charging every attempt means somebody signing in and
 * out through a shift on a shared field phone exhausts their own allowance
 * and is refused at a doorstep for no reason.
 */
describe("peeking without spending", () => {
  const options = { limit: 3, windowMs: 60_000 };

  it("reports what check would decide", () => {
    const limiter = new SlidingWindowRateLimiter(options);
    expect(limiter.peek("a", 0).allowed).toBe(true);
  });

  /*
    The property the whole idea rests on. If peeking spent the budget, moving
    sign-in to peek-then-charge-on-failure would change nothing.
  */
  it("records nothing, however many times it is called", () => {
    const limiter = new SlidingWindowRateLimiter(options);

    for (let i = 0; i < 50; i += 1) limiter.peek("a", 0);

    expect(limiter.check("a", 0).allowed).toBe(true);
    expect(limiter.check("a", 0).allowed).toBe(true);
    expect(limiter.check("a", 0).allowed).toBe(true);
    expect(limiter.check("a", 0).allowed).toBe(false);
  });

  it("refuses once the budget is genuinely spent", () => {
    const limiter = new SlidingWindowRateLimiter(options);

    for (let i = 0; i < 3; i += 1) limiter.check("a", 0);

    expect(limiter.peek("a", 0).allowed).toBe(false);
    expect(limiter.peek("a", 0).retryAfterSeconds).toBeGreaterThan(0);
  });

  it("allows again once the window has passed", () => {
    const limiter = new SlidingWindowRateLimiter(options);

    for (let i = 0; i < 3; i += 1) limiter.check("a", 0);

    expect(limiter.peek("a", 60_001).allowed).toBe(true);
  });

  /*
    The sign-in shape, end to end: successes cost nothing, so a person using
    the phone correctly all day never approaches the limit, while ten wrong
    passwords still close the door.
  */
  it("lets successes run forever while failures exhaust the budget", () => {
    const limiter = new SlidingWindowRateLimiter(options);
    const attempt = (correct: boolean, now: number) => {
      if (!limiter.peek("ana@example.test", now).allowed) return "refused";
      if (!correct) limiter.check("ana@example.test", now);
      return correct ? "signed in" : "wrong password";
    };

    for (let i = 0; i < 20; i += 1) {
      expect(attempt(true, i)).toBe("signed in");
    }

    expect(attempt(false, 100)).toBe("wrong password");
    expect(attempt(false, 101)).toBe("wrong password");
    expect(attempt(false, 102)).toBe("wrong password");
    expect(attempt(false, 103)).toBe("refused");
    // And the person who knows the password is refused too, which is the
    // trade-off per-email keying accepts and the route's comment states.
    expect(attempt(true, 104)).toBe("refused");
  });
});
