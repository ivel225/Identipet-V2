/**
 * A sliding-window rate limiter.
 *
 * This exists because `rate_limited` was already a modelled scan outcome —
 * present in the `ScanResult` union, carrying a `retryAfterSeconds` in the
 * scan contract, rendered by the scan panel, labelled on the dashboard and in
 * the audit log — and nothing in the application could produce it. A promised
 * failure mode that cannot occur is worse than an absent one: several files
 * carried branches that looked like coverage and were unreachable.
 *
 * ## What this is actually protecting
 *
 * Not the tag tokens. Those are 128-bit random, so guessing one is not a
 * threat any rate limit meaningfully changes.
 *
 * What it protects is the cost of asking. Every resolution writes a telemetry
 * row, so an unbounded caller can inflate the audit trail until it is useless
 * as an audit trail — and the scan endpoint is the one path in this system
 * that a device carried into the field can reach continuously. The threat
 * model is a lost or compromised phone with a valid session, not an anonymous
 * stranger: anonymous callers are already refused before any of this runs.
 *
 * ## Why a sliding window
 *
 * A fixed window resets on a boundary, so a caller gets the full allowance
 * twice in quick succession by straddling it — at a 60/minute limit, 120
 * requests in the two seconds either side of the minute mark. Keeping the
 * timestamps and expiring them individually costs a little memory and removes
 * that edge entirely.
 *
 * ## Time is injected
 *
 * Every method takes `now`. The limiter never reads the clock itself, so its
 * tests state elapsed time directly rather than sleeping, and a test suite
 * that has to sleep for a minute to check a one-minute window is a test suite
 * someone eventually deletes.
 */

export interface RateLimitDecision {
  /** Whether this request may proceed. */
  allowed: boolean;
  /**
   * Whole seconds until the caller can retry, rounded UP.
   *
   * Rounded up rather than to nearest because rounding down produces a number
   * that is still refused when the client obeys it, which reads to that client
   * as the limiter being broken.
   */
  retryAfterSeconds: number;
  /** Requests still available in the current window, after this one. */
  remaining: number;
  /**
   * True on the first refusal in a window, false on every refusal after it.
   *
   * This is what makes a flood auditable without letting it flood the audit.
   *
   * Recording every refusal hands the caller exactly the outcome the limit
   * exists to prevent: an audit trail too noisy to read. Recording none is
   * worse in a different way — a rogue device could hammer the register
   * continuously and leave no trace at all, in a system whose entire purpose
   * is to be auditable.
   *
   * One row per key per window is the bounded middle. The signal survives and
   * the volume cannot.
   */
  isFirstRefusalInWindow: boolean;
}

export interface RateLimitOptions {
  /** Requests permitted within the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /**
   * Most distinct keys held at once.
   *
   * Without a ceiling this is an unbounded Map keyed by whatever the caller
   * passes, which is a memory leak with a remote trigger. When the cap is
   * reached the most disposable keys are dropped; dropping a key is fail-OPEN
   * for that caller, which is the correct trade here — the alternative is
   * refusing legitimate field staff because a flood filled the table.
   */
  maxKeys?: number;
}

/** What is remembered per key. */
interface CallerWindow {
  /** Timestamps of the requests still inside the window, ascending. */
  times: number[];
  /** When a refusal was last reported for this key, or 0 for never. */
  reportedAt: number;
}

export class SlidingWindowRateLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  readonly #windows = new Map<string, CallerWindow>();

  constructor({ limit, windowMs, maxKeys = 10_000 }: RateLimitOptions) {
    if (limit < 1) throw new RangeError("limit must be at least 1");
    if (windowMs < 1) throw new RangeError("windowMs must be positive");
    this.#limit = limit;
    this.#windowMs = windowMs;
    this.#maxKeys = maxKeys;
  }

  /**
   * Record an attempt and decide whether it may proceed.
   *
   * A refused request is NOT counted against the window. Counting it would
   * extend the window every time a client retried, so a caller politely
   * obeying `Retry-After` could be locked out indefinitely by its own
   * compliance.
   */
  check(key: string, now: number): RateLimitDecision {
    const cutoff = now - this.#windowMs;
    const existing = this.#windows.get(key);
    const times = (existing?.times ?? []).filter((at) => at > cutoff);
    const reportedAt = existing?.reportedAt ?? 0;

    if (times.length >= this.#limit) {
      // The oldest surviving hit is what has to expire before a slot opens.
      const oldest = times[0]!;
      const waitMs = oldest + this.#windowMs - now;

      /*
        Report at most one refusal per window. A caller flooding for an hour
        produces roughly one audit row a minute rather than one per request,
        which keeps the trail readable while still recording that it happened.
      */
      const isFirstRefusalInWindow = reportedAt === 0 || now - reportedAt >= this.#windowMs;
      this.#windows.set(key, { times, reportedAt: isFirstRefusalInWindow ? now : reportedAt });

      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)),
        remaining: 0,
        isFirstRefusalInWindow,
      };
    }

    times.push(now);
    this.#windows.set(key, { times, reportedAt });
    this.#evictIfCrowded(now);

    return {
      allowed: true,
      retryAfterSeconds: 0,
      remaining: this.#limit - times.length,
      isFirstRefusalInWindow: false,
    };
  }

  /** Forget a key — used when a session ends, and by the tests. */
  forget(key: string): void {
    this.#windows.delete(key);
  }

  /** Distinct keys currently held. Exposed so the eviction can be tested. */
  get size(): number {
    return this.#windows.size;
  }

  /**
   * Drop keys whose entire window has elapsed, then the most disposable keys
   * if the table is still over its cap.
   *
   * Expiry alone is not enough: a flood of distinct keys arriving faster than
   * the window can retire them still grows without bound, which is why the
   * hard cap exists behind it.
   */
  #evictIfCrowded(now: number): void {
    if (this.#windows.size <= this.#maxKeys) return;

    const cutoff = now - this.#windowMs;
    for (const [key, window] of this.#windows) {
      const last = window.times[window.times.length - 1];
      if (last === undefined || last <= cutoff) this.#windows.delete(key);
    }

    if (this.#windows.size <= this.#maxKeys) return;

    /*
      Drop the keys with the MOST ALLOWANCE LEFT first.

      Forgetting a key is fail-open for that caller, so the question is which
      keys can be forgotten harmlessly. A key with one hit out of sixty carries
      almost no information; a key sitting at its limit carries all of the
      information this table exists to hold. Evicting by spare allowance is
      therefore both the information-preserving choice and the only one that is
      not a bypass.

      Two earlier attempts were bypasses, which is worth recording because both
      look reasonable:

        - Insertion order. A Map iterates in insertion order and `set` on an
          existing key does not move it, so that is creation order, not
          recency — and the caller being limited is usually the oldest entry.
        - Least recently active. Worse: a caller that has spent its budget is
          BLOCKED, so it stops producing hits, so it becomes the least recently
          active key and is evicted first.

      Both let an attacker clear their own window by flooding the table with
      fresh keys. Ordering by hits held makes the at-limit key the last thing
      to go, which is the opposite and correct end.
    */
    const disposable = [...this.#windows.entries()].sort((a, b) => {
      const spent = a[1].times.length - b[1].times.length;
      if (spent !== 0) return spent;
      // Tie-break on age, so equally-spent keys go oldest first.
      const lastA = a[1].times[a[1].times.length - 1] ?? 0;
      const lastB = b[1].times[b[1].times.length - 1] ?? 0;
      return lastA - lastB;
    });
    for (let i = 0; i < disposable.length - this.#maxKeys; i += 1) {
      this.#windows.delete(disposable[i]![0]);
    }
  }
}

/**
 * The budget for tag resolution.
 *
 * 60 per minute is deliberately far above human use and far below a script's.
 * A person scanning collars works at roughly one tag every three to five
 * seconds including handling the animal; a sustained one per second is not
 * something a clinic does. So this does not interrupt anybody doing the job,
 * while cutting an automated caller from thousands per minute to sixty.
 *
 * It is a per-staff-member budget, not a global one. A global limit would let
 * one misbehaving device deny the service to every other officer in the field,
 * which converts an abuse problem into an outage.
 */
export const SCAN_RATE_LIMIT: RateLimitOptions = { limit: 60, windowMs: 60_000 };
