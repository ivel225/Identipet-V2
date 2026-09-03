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

  /**
   * Actions that exist precisely because the caller has no session.
   *
   * The rule above is right for every action that operates ON the register.
   * Sign-in is not one of them: requiring it to resolve a viewer before
   * running would mean you must already be signed in to sign in.
   *
   * Listed individually with a reason rather than pattern-matched, so adding a
   * second exemption is a decision somebody writes down. The danger of an
   * allowlist here is that it is the obvious place to put an action that
   * "wouldn't work otherwise" — which is the description of the bug this file
   * exists to catch.
   */
  const NO_CALLER_BY_DESIGN: Record<string, string> = {
    "app/actions/auth.ts":
      "Sign-in and sign-out. Sign-in is the one action whose caller is by " +
      "definition unauthenticated; sign-out ends a session and is safe to call " +
      "without one. Neither reads or writes register data — they only exchange " +
      "credentials for a Supabase session cookie, and the database refuses " +
      "everything else until that session exists.",
    "auth/token/route.ts":
      "The field app's sign-in. Same reasoning as the browser's sign-in action " +
      "and the same single failure message: its caller is by definition " +
      "unauthenticated, since resolving a viewer first would mean you must " +
      "already be signed in to sign in. It reads and writes no register data — " +
      "it exchanges credentials for a Supabase token, refuses a deactivated " +
      "account, and rate-limits attempts per email. Every endpoint the device " +
      "goes on to call resolves the caller from that token as normal.",
  };

  it.each(routes.map((r) => [r.name, r] as const))(
    "%s resolves a viewer at all",
    (_name, route) => {
      if (route.name in NO_CALLER_BY_DESIGN) return;

      // A route that never asks who is calling is worse than one that asks
      // wrongly, and would otherwise slip past the check above.
      expect(route.source, `${route.name} never resolves a caller`).toMatch(
        /getApiViewer|getExplicitViewer/,
      );
    },
  );

  it("every exemption names a route that still exists, with a real reason", () => {
    /*
      Guards the allowlist. An entry for a deleted file is dead weight that
      makes the list look considered while protecting nothing, and a one-word
      reason is how an exemption gets added in a hurry and never revisited.
    */
    for (const [name, reason] of Object.entries(NO_CALLER_BY_DESIGN)) {
      expect(
        routes.some((r) => r.name === name),
        `${name} is exempted but no longer exists`,
      ).toBe(true);
      expect(reason.length, `${name}'s exemption needs a real reason`).toBeGreaterThan(60);
    }
  });
});

/**
 * Every tag action goes through the same capability guard.
 *
 * `manage_tags` is what stands between the register and anybody who can open
 * the scan screen — which is everybody, including field personnel. The actions
 * in that file issue tags, replace them, deactivate them, and now SEARCH pets
 * and return owner names.
 *
 * Checked at the source, for the reason this file already gives about routes:
 * the failure mode is a new action being written without the guard, and a
 * behavioural test only ever exists for the actions somebody remembered to
 * write one for. The brief is explicit that hiding a control is not
 * authorisation, so the server-side check is the one that counts.
 */
describe("collar tag actions are all behind the capability guard", () => {
  const source = readFileSync(join(ACTION_DIR, "tags.ts"), "utf8");

  /** Exported async functions in that file, which is its entire public surface. */
  const exported = [...source.matchAll(/export async function (\w+)\s*\(/g)].map((m) => m[1]);

  it("finds the actions, rather than passing over an empty list", () => {
    expect(exported.length).toBeGreaterThanOrEqual(4);
    expect(exported).toContain("issueTag");
    expect(exported).toContain("searchPetsForTagging");
  });

  it.each(exported)("%s awaits guard() before doing anything else", (name) => {
    const start = source.indexOf(`export async function ${name}`);
    const body = source.slice(source.indexOf("{", start));

    /*
      The FIRST statement, not merely somewhere in the body. A guard called
      after a read has already done the read — which for the search action
      would mean the owner names were fetched before anybody asked whether the
      caller may see them.
    */
    const firstStatement = body.slice(0, 200);
    expect(firstStatement, `${name} must start with: const refused = await guard();`).toMatch(
      /^\s*\{\s*const refused = await guard\(\);/,
    );
  });
});

/**
 * Nothing that serves a request may use the service-role client.
 *
 * `createAdminClient` bypasses every policy in migration 004. That is what the
 * key is for — seeding, and writing the `auth.users` row Supabase Auth owns —
 * and it is exactly why it must not appear on a path a browser or a phone can
 * reach. A route that reaches for it to "see all the rows" turns Row Level
 * Security into decoration for that endpoint.
 *
 * The module's own doc names two guards: `server-only`, which stops a CLIENT
 * import, and `check:bundle`, which stops the KEY shipping. Neither stops a
 * server-side route from calling it, and the doc says so — "silently, with no
 * failing test". This is that test.
 *
 * Scoped to `src/app`, which is every route, action, page and layout. Scripts
 * and seeds live outside it and are the legitimate callers.
 */
describe("the service-role client stays off every request path", () => {
  const APP_DIR = join(import.meta.dirname, "../../src/app");

  const served = filesNamed(APP_DIR, (name) => name.endsWith(".ts") || name.endsWith(".tsx")).map(
    (path) => ({
      name: path.split(sep).slice(-3).join("/"),
      source: readFileSync(path, "utf8"),
    }),
  );

  it("finds the request-path files, rather than passing over an empty list", () => {
    expect(served.length).toBeGreaterThan(20);
  });

  it.each(served.map((f) => [f.name, f] as const))("%s", (_name, file) => {
    /*
      Both spellings. The import path catches the module, and the function name
      catches a re-export routed through somewhere else — which is how this
      would actually arrive, since nobody writes the scary import directly.
    */
    expect(file.source, `${file.name} imports the service-role client`).not.toMatch(
      /from\s+["'][^"']*supabase\/admin["']/,
    );
    expect(file.source, `${file.name} calls createAdminClient`).not.toMatch(/createAdminClient/);
  });
});
