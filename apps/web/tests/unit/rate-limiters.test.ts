import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every in-memory rate limiter, counted.
 *
 * This exists because the deployment checklist said "move all THREE rate
 * limiters to a shared store" and there are five. That is not a typo with no
 * consequence: the item is a pre-deployment instruction somebody will work
 * through once, and migrating three of five leaves two silently per-process —
 * each instance granting its own full allowance, the effective limit
 * multiplied by the instance count, and every window forgotten on restart.
 * A checklist that undercounts the thing it is asking you to migrate reads as
 * done when it is not.
 *
 * The two that had been forgotten are tag issuance — which MINTS tag payloads,
 * so an unbounded caller burns through the physical stock the office bought —
 * and pet search, which returns owner names and is the register's front door.
 *
 * ## Why the source is read rather than the modules imported
 *
 * These live in Route Handlers that pull in `server-only` and `next/headers`,
 * neither of which loads outside a request. The same reason
 * `api-routes-fail-closed.test.ts` reads source: the failure being prevented
 * is a route being WRITTEN a certain way, and a behavioural test only exists
 * for the routes somebody remembered to write one for.
 */

const SRC = join(import.meta.dirname, "../../src");

/**
 * The limiters this project knows it has.
 *
 * Paths relative to `src`, and this list is the checklist's list. Adding a
 * sixth limiter fails here until it is added to both — which is the whole
 * point, because the cost of forgetting is only paid on the day somebody runs
 * a second instance.
 */
const DECLARED = [
  "app/api/pets/search/route.ts",
  "app/api/scan/resolve/route.ts",
  "app/api/sync/route.ts",
  "app/api/tags/issue/route.ts",
  "lib/auth/attempts.ts",
].sort();

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) filesUnder(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function limiterFiles(): string[] {
  return filesUnder(SRC)
    .filter((file) => readFileSync(file, "utf8").includes("new SlidingWindowRateLimiter("))
    .map((file) => file.slice(SRC.length + 1).replace(/\\/g, "/"))
    .sort();
}

describe("the rate limiters this build holds in memory", () => {
  it("are exactly the ones the deployment checklist names", () => {
    /*
      Both directions. A limiter that exists and is not declared is one the
      migration will miss; a declaration with no limiter behind it is an
      instruction to migrate something that is not there, which wastes the time
      of whoever is working the checklist and teaches them to skim it.
    */
    expect(limiterFiles()).toEqual(DECLARED);
  });

  it("is a list the checklist actually carries", () => {
    // The assertion above is only worth anything if the document agrees. Read
    // rather than assumed, because these two drifting apart is exactly what
    // produced "three".
    const handoff = readFileSync(join(SRC, "../../../HANDOFF.md"), "utf8");

    expect(handoff).toContain("Move all FIVE rate limiters");
    for (const file of DECLARED) {
      const endpoint = file.startsWith("app/api/")
        ? `/${file.slice("app/".length).replace(/\/route\.ts$/, "")}`
        : file.replace("lib/", "lib/");
      expect(handoff, `the checklist does not name ${endpoint}`).toContain(endpoint);
    }
  });
});

describe("each limiter is consulted, not merely constructed", () => {
  it.each(DECLARED)("%s asks its budget before doing the work", (file) => {
    /*
      Constructing a limiter and never calling it is a guard that looks present
      in review and does nothing — the shape this whole harness exists to find.
      `check` spends the budget; `peek` reads it without spending, which is what
      sign-in deliberately does so that correct use through a shift cannot
      exhaust somebody's own allowance.
    */
    const source = readFileSync(join(SRC, file), "utf8");
    expect(source, `${file} constructs a limiter it never asks`).toMatch(/\.(check|peek)\(/);
  });
});
