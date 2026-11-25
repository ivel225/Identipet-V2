import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every rate limiter, counted — and now, counted in one place.
 *
 * This began because the deployment checklist said "move all THREE rate
 * limiters to a shared store" and there were five. That item has since been
 * done: the windows live in `rate_limit_windows` when the backend is
 * PostgreSQL, and `lib/rate-limit/limiter.ts` is the only module that decides
 * which backend answers.
 *
 * The failure being guarded has moved with it, and it is worth naming the new
 * one rather than deleting the file. It used to be "somebody migrates three of
 * five". It is now "a route quietly stops asking" — the limiter is no longer
 * constructed beside the endpoint it protects, so its absence there is
 * invisible in review of that file. A route that never calls the limiter looks
 * exactly like one that does, minus one line.
 *
 * ## Why the source is read rather than the modules imported
 *
 * These live in Route Handlers that pull in `server-only` and `next/headers`,
 * neither of which loads outside a request. The same reason
 * `api-routes-fail-closed.test.ts` reads source: the failure being prevented is
 * a route being WRITTEN a certain way, and a behavioural test only exists for
 * the routes somebody remembered to write one for.
 */

const SRC = join(import.meta.dirname, "../../src");

/** The single module allowed to construct a limiter. */
const THE_ONE_PLACE = "lib/rate-limit/limiter.ts";

/**
 * Every endpoint that must spend a budget, and the bucket it must spend.
 *
 * The bucket is checked, not merely the call. A route that asks for the wrong
 * bucket is limited at somebody else's number and shares somebody else's
 * window — the sync route charging against `scan` would let a device drain its
 * outbox until scanning stopped working, which is the opposite of the
 * separation the buckets exist to give.
 */
const SHARED_CALLERS: [file: string, bucket: string][] = [
  ["app/api/pets/search/route.ts", "pet_search"],
  ["app/api/scan/resolve/route.ts", "scan"],
  ["app/api/sync/route.ts", "sync"],
  ["app/api/sync-logs/route.ts", "sync_logs"],
  ["app/api/tags/issue/route.ts", "tag_issue"],
  ["lib/auth/attempts.ts", "signin"],
];
const CALLERS: [file: string, bucket: string][] = [
  ...SHARED_CALLERS,
  ["app/api/offline-register/route.ts", "offline_register"],
];

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) filesUnder(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function relative(file: string): string {
  return file.slice(SRC.length + 1).replace(/\\/g, "/");
}

function constructionSites(): string[] {
  return filesUnder(SRC)
    .filter((file) => readFileSync(file, "utf8").includes("new SlidingWindowRateLimiter("))
    .map(relative)
    .sort();
}

describe("where a rate limiter may be built", () => {
  it("is exactly one module", () => {
    /*
      Five construction sites became one so that the storage could be swapped
      once rather than five times. A sixth appearing anywhere else is a limiter
      that stays in process memory after the others moved — the failure the
      original "three of five" reading of the checklist would have produced,
      arriving by a different route.
    */
    expect(constructionSites()).toEqual([THE_ONE_PLACE]);
  });

  it("and that module offers both spending and peeking", () => {
    // `peek` is not a convenience. Sign-in consults its budget and spends it
    // only on failure, so that signing in and out through a shift on a shared
    // field phone cannot exhaust somebody's own allowance.
    const source = readFileSync(join(SRC, THE_ONE_PLACE), "utf8");

    expect(source).toContain("export async function spendRateLimit");
    expect(source).toContain("export async function peekRateLimit");
  });
});

describe("every endpoint that had a budget still asks for one", () => {
  it.each(CALLERS)("%s spends the %s bucket", (file, bucket) => {
    const source = readFileSync(join(SRC, file), "utf8");

    expect(source, `${file} no longer consults any rate limiter`).toMatch(
      /(spend|peek)RateLimit\(/,
    );
    expect(source, `${file} does not name the ${bucket} bucket`).toContain(`"${bucket}"`);
  });

  it("covers every bucket the limiter defines", () => {
    /*
      Both directions. A bucket with no caller is a limit nothing enforces; a
      caller with no bucket cannot compile. This is the half that would
      otherwise rot silently — and the checklist undercounting the limiters is
      exactly what happened the last time nothing checked the total.
    */
    const source = readFileSync(join(SRC, THE_ONE_PLACE), "utf8");
    const declared = [
      ...source
        .slice(source.indexOf("export type RateLimitBucket"), source.indexOf("const OPTIONS"))
        .matchAll(/"(\w+)"/g),
    ].map((m) => m[1]);

    expect(declared.length).toBe(CALLERS.length);
    expect(declared.sort()).toEqual(CALLERS.map(([, b]) => b).sort());
  });
});

describe("the deployment checklist", () => {
  const handoff = readFileSync(join(SRC, "../../../HANDOFF.md"), "utf8");

  it("names every endpoint that carries a budget", () => {
    // Read rather than assumed, because these two drifting apart is what
    // produced "three" in the first place.
    for (const [file] of SHARED_CALLERS) {
      const endpoint = file.startsWith("app/api/")
        ? `/${file.slice("app/".length).replace(/\/route\.ts$/, "")}`
        : file;
      expect(handoff, `the checklist does not name ${endpoint}`).toContain(endpoint);
    }
  });

  it("no longer asks for a migration that has been done", () => {
    /*
      The item said "Move all FIVE rate limiters to a shared store". It has
      been moved. A checklist that still demands finished work is read as
      wrong, and a checklist read as wrong stops being worked through — which
      is how the remaining items get skipped.
    */
    expect(handoff).not.toContain("Move all FIVE rate limiters");
  });
});
