import "server-only";

import { AUTH_RATE_LIMIT, SlidingWindowRateLimiter } from "@identipet/domain";

/**
 * One sign-in budget, shared by every door into the application.
 *
 * ## Why it is shared
 *
 * There are two ways to present a password: the browser's `signIn` Server
 * Action and `POST /api/auth/token` for the field app. A limiter owned by
 * either one is not a limit — it is a preference. Somebody working through
 * passwords simply uses the unlimited door, and for a while that is exactly
 * what this project had: the device route counted attempts and the browser
 * action counted nothing.
 *
 * The budget is keyed by EMAIL, so it follows the account rather than the
 * client, and ten failures close it however they were spread across the two.
 *
 * ## Why it is spent by failures
 *
 * `peek` reports what `check` would decide without recording, so a caller
 * consults the budget first and spends it only when the password was wrong.
 * Consulting first is what keeps it a limit rather than a tally: a budget
 * checked only afterwards would admit any number of simultaneous guesses.
 *
 * A correct password costs nothing. A shared field phone is signed in and out
 * through a shift, and charging every attempt would exhaust the allowance
 * through entirely correct use — refusing somebody at a doorstep for no
 * reason.
 *
 * ## What this is not
 *
 * Process memory. Two instances grant two budgets, and a restart forgets every
 * window. Honest for a single-instance pilot and wrong beyond it; the
 * deployment checklist carries it as a blocking item alongside the other two
 * limiters.
 */

const attempts = new SlidingWindowRateLimiter(AUTH_RATE_LIMIT);

/** Whether another attempt may be made for this address. Records nothing. */
export function mayAttemptSignIn(email: string, now = Date.now()) {
  return attempts.peek(normalise(email), now);
}

/** Charge one failed attempt. Only failures are charged. */
export function recordFailedSignIn(email: string, now = Date.now()): void {
  attempts.check(normalise(email), now, 1);
}

/*
  Addresses are compared case-insensitively, so the budget must be too.
  Otherwise `Ana@…` and `ana@…` are separate budgets for one account, and the
  limit multiplies by however many casings somebody tries.
*/
function normalise(email: string): string {
  return email.trim().toLowerCase();
}
