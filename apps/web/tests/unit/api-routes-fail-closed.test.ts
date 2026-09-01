import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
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

function routeFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) routeFiles(full, out);
    else if (entry === "route.ts") out.push(full);
  }
  return out;
}

const routes = routeFiles(API_DIR).map((path) => ({
  path,
  name: path.slice(path.indexOf("api")).replace(/\\/g, "/"),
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
    expect(routes.length).toBeGreaterThan(3);
  });
});

describe("no API route can be reached without a credential", () => {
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
