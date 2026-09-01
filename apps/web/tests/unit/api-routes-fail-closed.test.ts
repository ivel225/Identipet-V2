import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every API route must resolve its caller through `getApiViewer`.
 *
 * `getViewer()` falls back to **administrator** when no cookie is set. That is
 * a deliberate convenience for someone opening the app in a browser for the
 * first time, and it is catastrophic on a route: an API call carrying no
 * credential at all is served as an admin.
 *
 * This is not hypothetical and it is not a one-off. It shipped on
 * `/api/scan/resolve`, was fixed, and was then found again — by probing the
 * running server, not by any test — on `/api/reports/[kind]` and
 * `/api/map/households`, where an anonymous request returned 200 with the
 * entire owner register including exact coordinates.
 *
 * Both times the reason the suite missed it was the same: every end-to-end test
 * authenticates before it does anything, so none of them describes a caller
 * with no credential.
 *
 * Fixing the two routes does not stop the third. This does. It reads the source
 * rather than the behaviour, because the failure is a route being *written*
 * wrong, and a behavioural test only exists for routes someone remembered to
 * write one for.
 */

const API_DIR = join(import.meta.dirname, "../../src/app/api");
const ACTION_DIR = join(import.meta.dirname, "../../src/app/actions");

/**
 * The role switcher itself. It has no caller to resolve — deciding who you are
 * is what it does — so it is the one file exempt from both rules below.
 */
const EXEMPT = new Set(["dev-session.ts"]);

function filesNamed(dir: string, match: (name: string) => boolean, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) filesNamed(full, match, out);
    else if (match(entry) && !EXEMPT.has(entry)) out.push(full);
  }
  return out;
}

/**
 * Server Actions are POST endpoints too, and they mutate.
 *
 * The same fallback that served the register to anonymous callers would let one
 * write records. A real browser always has the cookie by the time it can submit
 * anything, because proxy.ts mints it on the navigation that delivered the
 * form — so requiring an explicit session costs a real user nothing.
 */
const entryPoints = [
  ...filesNamed(API_DIR, (name) => name === "route.ts"),
  ...filesNamed(ACTION_DIR, (name) => name.endsWith(".ts")),
];

const routes = entryPoints.map((path) => ({
  path,
  // Node's own separator, so this reads the same on either platform without a
  // hand-escaped character class.
  name: path.split(sep).slice(-3).join("/"),
  // Comments discuss getViewer by name on purpose, explaining why it is wrong.
  // Only real calls count.
  source: readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("*") && !line.trimStart().startsWith("//"))
    .join("\n"),
}));

describe("the route inventory is real", () => {
  it("finds routes, rather than passing over an empty list", () => {
    // Without this, a wrong path would make every assertion below vacuous.
    expect(routes.length).toBeGreaterThan(10);
    expect(routes.some((r) => r.name.includes("api/"))).toBe(true);
    expect(routes.some((r) => r.name.includes("actions/"))).toBe(true);
  });
});

describe("no route or action can be reached without a credential", () => {
  it.each(routes.map((r) => [r.name, r] as const))("%s", (_name, route) => {
    expect(
      route.source,
      `${route.name} calls getViewer(), which serves an anonymous caller as an administrator. Use getApiViewer(request).`,
    ).not.toMatch(/\bawait\s+getViewer\s*\(/);
  });

  it.each(routes.map((r) => [r.name, r] as const))(
    "%s resolves a viewer at all",
    (_name, route) => {
      // A route that never asks who is calling is worse than one that asks
      // wrongly, and would otherwise slip past the check above.
      expect(route.source, `${route.name} never resolves a caller`).toMatch(
        /getApiViewer|getExplicitViewer/,
      );
    },
  );
});
