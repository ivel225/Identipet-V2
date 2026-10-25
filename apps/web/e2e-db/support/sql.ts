import { execFileSync, execSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import { loadEnvConfig } from "@next/env";

/**
 * Run a statement against the local database, for the state a request cannot
 * reach.
 *
 * Used sparingly and only for SETUP. Asserting through SQL what the application
 * is supposed to answer would test the database instead of the product, which
 * is what `supabase/tests/*.sql` is for. This exists for the opposite problem:
 * putting the world into a known state before a request is made.
 *
 * ## Why this became necessary
 *
 * The rate limit windows used to live in process memory, and this config starts
 * a fresh server for every run, so every budget was empty at the first request
 * — `api-device.db.spec.ts` said so in as many words and relied on it.
 *
 * Deployment checklist item 14 moved those windows into `rate_limit_windows`,
 * because a limit that a restart forgets is not much of a limit when the thing
 * being limited is password guessing. The same property that makes it correct
 * in the pilot makes it sticky in a test suite: a spec that spends an address's
 * sign-in budget leaves it spent for the NEXT run too, and the failure surfaces
 * as an unrelated test getting 429 where it expected 401.
 *
 * Shelling out to `docker exec psql` rather than opening a connection, because
 * that is how `check-scan-parity.mjs` and its siblings reach the same database
 * and this config already requires the local stack to be up.
 */

function container(): string {
  const name = execSync('docker ps --format "{{.Names}}"', { encoding: "utf8" })
    .split("\n")
    .find((n) => n.trim().startsWith("supabase_db_"))
    ?.trim();

  if (!name) {
    throw new Error(
      "No supabase_db_* container is running. This suite needs the local stack: npx supabase start",
    );
  }
  return name;
}

/** Execute SQL and return whatever psql printed, unaligned and untitled. */
export function sql(statement: string): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container(),
      "psql",
      "-v",
      "ON_ERROR_STOP=1",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-tAf",
      "-",
    ],
    { encoding: "utf8", input: statement },
  ).trim();
}

/**
 * Empty an address's sign-in budget.
 *
 * The key is an HMAC of the lowercased address under the service-role key,
 * matching what `lib/rate-limit/limiter.ts` sends — the table never holds an
 * address, and an outsider cannot work out which key is whose. Reproduced here
 * rather than imported because the limiter is `server-only` and will not load
 * in a test process. The secret is read the way the server under test reads it
 * (Next's own env loader), and the plain digest is cleared too, for a server
 * started without the key.
 */
export function forgetSignInBudget(email: string): void {
  const subject = email.trim().toLowerCase();
  // Playwright runs from apps/web, as playwright.db.config.ts assumes.
  loadEnvConfig(process.cwd());
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const digests = [createHash("sha256").update(subject).digest("hex")];
  if (secret) {
    digests.push(
      createHmac("sha256", `identipet:rate-limit:signin:v1:${secret}`)
        .update(subject)
        .digest("hex"),
    );
  }
  const keys = digests.map((d) => `'signin:${d}'`).join(", ");
  sql(`delete from public.rate_limit_windows where key in (${keys});`);
}

/**
 * Empty every window in one bucket.
 *
 * For specs that deliberately exhaust a budget. They must clean up after
 * themselves for the same reason the sign-in test now does: the window outlives
 * the server, so a spec that spends the scan budget leaves the NEXT run
 * starting at its limit, and the failure appears somewhere else as an
 * unexplained 429.
 *
 * Keys are `<bucket>:<profile id>`, so the prefix is the bucket. Written as a
 * LIKE on the prefix rather than by profile, because a test that has just
 * flooded a limiter should not have to know whose budget it spent.
 */
export function forgetBucket(bucket: string): void {
  sql(`delete from public.rate_limit_windows where key like '${bucket}:%';`);
}
