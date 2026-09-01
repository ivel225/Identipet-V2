import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";

/**
 * Give a browser an EXPLICIT dev session on first visit.
 *
 * ⚠ Development only. This is not authentication and grants nothing.
 *
 * The problem it fixes was a split brain. Page rendering used `getViewer()`,
 * which falls back to administrator when no cookie is set, so a first-time
 * visitor saw the whole application as Ana Reyes. API routes use
 * `getExplicitViewer()`, which correctly refuses a request carrying no
 * credential at all. The result: every page rendered as an administrator while
 * every API call from those same pages returned 401 — and the first
 * browser-driven API feature to be built (photo upload) simply did not work,
 * with a generic error, for anyone who had not used the role switcher first.
 *
 * The end-to-end tests never saw it, because they set the cookie themselves
 * before every navigation.
 *
 * Writing the cookie makes the two agree: after this runs, "who is this
 * request from" has one answer whether it is asked by a page or by a route.
 * The fail-closed property of the API is untouched, because:
 *
 *   * `/api/*` is excluded below. An API client that sends no credential still
 *     gets nothing — the cookie is minted for document navigations only, so a
 *     request that never loads a page never acquires one.
 *   * The cookie is only ever set when absent, so switching roles sticks.
 *
 * When Supabase Auth lands this file goes with the rest of the dev session. It
 * is gated on DEV_SESSION_ENABLED, the same flag the session itself uses, so it
 * cannot survive into a build configured with a real session.
 */

const DEV_ROLE_COOKIE = "identipet_dev_role";
const DEFAULT_ROLE = "administrator";

export function proxy(request: NextRequest) {
  const response = NextResponse.next();

  // One source of truth with the session itself. `source.ts` is a plain
  // constant module with no server-only import, so it is safe in this runtime —
  // the docs' warning about shared modules is about mutable state, not
  // constants.
  if (!DEV_SESSION_ENABLED) return response;
  if (request.cookies.get(DEV_ROLE_COOKIE)) return response;

  response.cookies.set({
    name: DEV_ROLE_COOKIE,
    value: DEFAULT_ROLE,
    path: "/",
    sameSite: "lax",
    // Readable by the role switcher in the browser, which is the whole point
    // of a visible development affordance. It protects nothing, so marking it
    // httpOnly would imply a security property it does not have.
    httpOnly: false,
  });

  return response;
}

export const config = {
  /*
    Document navigations only.

    `/api/*` is excluded deliberately and must stay excluded: minting a session
    cookie for an API request would hand an anonymous caller an administrator
    session, which is the exact defect `getExplicitViewer()` exists to prevent.
    Static assets are excluded because there is no reason to run on them.
  */
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js).*)"],
};
