import "server-only";

import { peekRateLimit, spendRateLimit } from "@/lib/rate-limit/limiter";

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
 * ## Where the window lives
 *
 * `lib/rate-limit/limiter.ts` decides that, not this file. Against fixtures it
 * is process memory; against PostgreSQL it is `rate_limit_windows`, shared by
 * every instance. This one mattered most of the five, which is why the
 * deployment checklist singled it out: two instances grant two budgets, so a
 * guessable address gets twice the guesses per window, and a deploy resets
 * them all.
 *
 * The address is HASHED before it reaches the database. `rate_limit_windows`
 * would otherwise become a list of every address anybody has tried to sign in
 * as, which in an office of four people with predictable addresses is a
 * disclosure in its own right.
 */

/** Whether another attempt may be made for this address. Records nothing. */
export async function mayAttemptSignIn(email: string, now = Date.now()) {
  return peekRateLimit("signin", normalise(email), 1, now);
}

/** Charge one failed attempt. Only failures are charged. */
export async function recordFailedSignIn(email: string, now = Date.now()): Promise<void> {
  await spendRateLimit("signin", normalise(email), 1, now);
}

/*
  Addresses are compared case-insensitively, so the budget must be too.
  Otherwise `Ana@…` and `ana@…` are separate budgets for one account, and the
  limit multiplies by however many casings somebody tries.
*/
function normalise(email: string): string {
  return email.trim().toLowerCase();
}
