import "server-only";

import { createHash, createHmac } from "node:crypto";
import {
  AUTH_RATE_LIMIT,
  OFFLINE_REGISTER_RATE_LIMIT,
  PET_SEARCH_RATE_LIMIT,
  SCAN_RATE_LIMIT,
  SYNC_RATE_LIMIT,
  SYNC_LOG_RATE_LIMIT,
  SlidingWindowRateLimiter,
  TAG_ISSUE_RATE_LIMIT,
  type RateLimitOptions,
} from "@identipet/domain";
import { DATA_SOURCE } from "@/lib/data/source";
import { createClient } from "@/lib/supabase/server";

/**
 * The one place a rate limit is spent, whichever backend is running.
 *
 * Deployment checklist item 14. Five limiters each held a `SlidingWindowRateLimiter`
 * in module scope, which is honest for a single-instance pilot and wrong beyond
 * it: each instance grants its own full allowance, so the effective limit is
 * multiplied by the instance count, and a restart forgets every window.
 *
 * Sign-in is where that matters most. It is the only thing standing between a
 * guessable address and unlimited password attempts, and the office is four
 * people with addresses of the form firstname.lastname@cdo.local.
 *
 * ## Only the storage changes
 *
 * The decision is the same sliding window in both backends, and the same four
 * departures from a naive counter. `supabase/tests/rate-limit.sql` runs those
 * four against PostgreSQL and `check-rate-limit-parity.mjs` compares the
 * budgets, because a rule written once in TypeScript and once in SQL is a rule
 * that drifts.
 *
 * ## Why the subject is passed but the database ignores it
 *
 * `rate_limit_consume` derives its key from `auth.uid()` and will not accept
 * one. If it did, any signed-in member of staff could exhaust a colleague's
 * scan budget by naming their profile id — ids that are on screen in user
 * management. The fixtures backend has no session to derive from, so the
 * subject is passed for its benefit; `profiles.id` IS `auth.users.id`, so both
 * backends key on the same value and the parity is real rather than nominal.
 */

export type RateLimitBucket =
  "scan" | "sync" | "signin" | "tag_issue" | "pet_search" | "offline_register" | "sync_logs";

/**
 * The budgets, for the in-memory backend.
 *
 * PostgreSQL holds its own copy in `rate_limit_budget`, because a limit passed
 * in by the caller is not a limit — anyone could ask for a million. The two are
 * compared by `pnpm check:rate-limit-parity`.
 */
const OPTIONS: Record<RateLimitBucket, RateLimitOptions> = {
  scan: SCAN_RATE_LIMIT,
  sync: SYNC_RATE_LIMIT,
  sync_logs: SYNC_LOG_RATE_LIMIT,
  signin: AUTH_RATE_LIMIT,
  tag_issue: TAG_ISSUE_RATE_LIMIT,
  pet_search: PET_SEARCH_RATE_LIMIT,
  offline_register: OFFLINE_REGISTER_RATE_LIMIT,
};

export interface RateLimitVerdict {
  allowed: boolean;
  retryAfterSeconds: number;
  remaining: number;
  isFirstRefusalInWindow: boolean;
}

const memory = new Map<RateLimitBucket, SlidingWindowRateLimiter>();

function inMemory(bucket: RateLimitBucket): SlidingWindowRateLimiter {
  const existing = memory.get(bucket);
  if (existing) return existing;

  const made = new SlidingWindowRateLimiter(OPTIONS[bucket]);
  memory.set(bucket, made);
  return made;
}

/**
 * The address, as the database is allowed to see it.
 *
 * A digest, never the address. `rate_limit_windows` would otherwise become a
 * list of every address anybody has tried to sign in as, which in an office of
 * four people with predictable addresses is a disclosure in its own right — and
 * it would sit in a table that outlives the attempt. The SQL checks the shape,
 * so a caller cannot pass an address instead.
 *
 * KEYED with a server-only secret. `rate_limit_signin` has to be callable
 * before anyone has signed in, so anybody holding the public key can call it.
 * With a plain SHA-256 of a guessable address, that let a stranger spend a
 * named person's budget and lock them out without ever trying a password. An
 * HMAC under a secret only the server holds means an outsider can spend only
 * keys that belong to nobody.
 *
 * The secret is the service-role key, which production refuses to start
 * without (lib/deploy/preflight.ts) and which never leaves the server. The
 * label keeps this use of it separate from any other. Rotating that key
 * resets every sign-in budget, which is harmless. Without it — a developer
 * machine on fixtures — the plain digest is used.
 */
const SIGNIN_KEY_LABEL = "identipet:rate-limit:signin:v1";

function digest(subject: string): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) return createHash("sha256").update(subject).digest("hex");
  return createHmac("sha256", `${SIGNIN_KEY_LABEL}:${secret}`).update(subject).digest("hex");
}

/**
 * Which failures mean "the limiter is not there" as opposed to "the database
 * had a bad moment".
 *
 * The distinction decides the direction of failure, and getting it the wrong
 * way round is expensive in both directions.
 *
 * A MISSING function is a deployment that did not run the migration. Failing
 * open there would leave every limiter silently switched off while the rest of
 * the application worked perfectly — the quiet failure this whole item exists
 * to prevent, and one nobody would notice until it was being abused. So that
 * one fails CLOSED, loudly, on the first request.
 *
 * Everything else fails OPEN. Every endpoint behind these limiters reads the
 * same PostgreSQL, and GoTrue is backed by it too, so a database that cannot
 * answer this RPC cannot serve the request either: refusing first would only
 * change the error message, while a transient blip refusing every scan would
 * stop field staff working at a doorstep for a reason that had nothing to do
 * with them.
 */
function limiterIsAbsent(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  // PGRST202: PostgREST could not find the function in its schema cache.
  // 42883: PostgreSQL's own undefined_function.
  return (
    error.code === "PGRST202" ||
    error.code === "42883" ||
    /could not find the function|does not exist/i.test(error.message ?? "")
  );
}

interface Row {
  allowed: boolean;
  retry_after_seconds: number;
  remaining: number;
  is_first_refusal: boolean;
}

async function askDatabase(
  bucket: RateLimitBucket,
  subject: string,
  cost: number,
  spend: boolean,
): Promise<RateLimitVerdict> {
  const supabase = await createClient();

  const { data, error } =
    bucket === "signin"
      ? await supabase.rpc("rate_limit_signin", {
          p_subject_digest: digest(subject),
          p_spend: spend,
        })
      : await supabase.rpc("rate_limit_consume", {
          p_bucket: bucket,
          p_cost: cost,
          p_spend: spend,
        });

  if (error) {
    if (limiterIsAbsent(error)) {
      throw new Error(
        `The ${bucket} rate limiter is not installed in this database. ` +
          "Apply the rate_limit_shared_store migration before serving traffic.",
      );
    }

    /*
      Named in the log rather than swallowed. Failing open is the right trade
      and it is still a fault: without a line here, a database that has been
      rejecting these calls for a week looks exactly like one that has not.
    */
    console.error(`rate limit (${bucket}) could not be consulted; allowing:`, error.message);
    return { allowed: true, retryAfterSeconds: 0, remaining: OPTIONS[bucket].limit, ...noReport };
  }

  const row = (data as Row[] | null)?.[0];

  if (!row) {
    console.error(`rate limit (${bucket}) returned no row; allowing`);
    return { allowed: true, retryAfterSeconds: 0, remaining: OPTIONS[bucket].limit, ...noReport };
  }

  return {
    allowed: row.allowed,
    retryAfterSeconds: row.retry_after_seconds,
    remaining: row.remaining,
    isFirstRefusalInWindow: row.is_first_refusal,
  };
}

const noReport = { isFirstRefusalInWindow: false };

/**
 * Spend one request (or `cost` operations) against a bucket's budget.
 *
 * `now` is honoured by the in-memory backend and IGNORED by PostgreSQL, which
 * is deliberate rather than an omission. The database reads `clock_timestamp()`
 * itself, because a time supplied by the caller is a time the caller can
 * choose: passing an hour ago would empty the window and passing the future
 * would expire it. The parameter exists so the in-memory tests can state
 * elapsed time rather than sleep for a minute to check a one-minute window.
 */
export async function spendRateLimit(
  bucket: RateLimitBucket,
  subject: string,
  cost = 1,
  now = Date.now(),
): Promise<RateLimitVerdict> {
  if (DATA_SOURCE !== "supabase" || bucket === "offline_register") {
    return inMemory(bucket).check(subject, now, cost);
  }
  return askDatabase(bucket, subject, cost, true);
}

/**
 * Decide WITHOUT recording anything, refusal report included.
 *
 * Sign-in peeks before trying and spends only on failure. Charging every
 * attempt means somebody signing in and out through a shift on a shared field
 * phone exhausts their own allowance through entirely correct use, and is then
 * locked out at a doorstep.
 */
export async function peekRateLimit(
  bucket: RateLimitBucket,
  subject: string,
  cost = 1,
  now = Date.now(),
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  if (DATA_SOURCE !== "supabase" || bucket === "offline_register") {
    return inMemory(bucket).peek(subject, now, cost);
  }

  const verdict = await askDatabase(bucket, subject, cost, false);
  return { allowed: verdict.allowed, retryAfterSeconds: verdict.retryAfterSeconds };
}
