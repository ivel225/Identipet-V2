import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";

/**
 * Two things happen before a page renders: a Content Security Policy is
 * attached, and — in development only — the browser is given an explicit
 * session.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * 1. CONTENT SECURITY POLICY
 * ────────────────────────────────────────────────────────────────────────────
 *
 * `next.config.ts` sets a CSP on `/sw.js` and nothing else, so the application
 * itself — a staff tool holding household names, contact numbers, photographs
 * and exact coordinates — had no script restriction at all. One injected script
 * could read every one of those and post them anywhere.
 *
 * A nonce is minted per request and Next applies it to its own inline scripts,
 * which is why this must be built here rather than in `next.config.ts`: that
 * file's headers are static, and a fixed nonce is not a nonce.
 *
 * `style-src` allows inline styles and `script-src` does not. That asymmetry is
 * deliberate. MapLibre writes style attributes as it draws, and `next/font`
 * injects a style block, so locking styles would break the map for no
 * meaningful gain — a style injection cannot exfiltrate a contact number. A
 * script injection can, so scripts get the nonce and `strict-dynamic`.
 *
 * The only external origin allowed is the map tile host. Everything else,
 * including photographs, is same-origin by design.
 */

const TILES = "https://tiles.openfreemap.org";

function policy(nonce: string, isDev: boolean): string {
  return [
    "default-src 'self'",
    // 'unsafe-eval' is React's development-only error reconstruction. Next's
    // own guide calls it out; it is absent from production.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${isDev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // blob: for the canvases MapLibre draws into; data: for inline SVG icons.
    `img-src 'self' data: blob: ${TILES}`,
    `font-src 'self' ${TILES}`,
    `connect-src 'self' ${TILES}`,
    // The MapLibre worker is served from this origin, deliberately — see
    // scripts/copy-maplibre-worker.mjs for why it is not left to the bundler.
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Belt and braces with X-Frame-Options, which older browsers honour and
    // this directive supersedes.
    "frame-ancestors 'none'",
  ].join("; ");
}

/**
 * ────────────────────────────────────────────────────────────────────────────
 * 2. AN EXPLICIT DEVELOPMENT SESSION
 * ────────────────────────────────────────────────────────────────────────────
 *
 * ⚠ Development only. This is not authentication and grants nothing.
 *
 * The problem it fixes was a split brain. Page rendering used `getViewer()`,
 * which falls back to administrator when no cookie is set, so a first-time
 * visitor saw the whole application as Ana Reyes. API routes use
 * `getExplicitViewer()`, which correctly refuses a request carrying no
 * credential. The result: every page rendered as an administrator while every
 * API call from those same pages returned 401 — and the first browser-driven
 * API feature to be built (photo upload) simply did not work, with a generic
 * error, for anyone who had not used the role switcher first.
 *
 * The end-to-end tests never saw it, because they set the cookie themselves
 * before every navigation.
 *
 * `/api/*` is excluded below and must stay excluded: minting a session for an
 * API request would hand an anonymous caller an administrator, which is the
 * defect `getExplicitViewer()` exists to prevent. That exclusion is
 * mutation-tested.
 *
 * When Supabase Auth lands, this half goes with the rest of the dev session.
 * The CSP above stays.
 */

const DEV_ROLE_COOKIE = "identipet_dev_role";
const DEFAULT_ROLE = "administrator";

export function proxy(request: NextRequest) {
  const nonce = crypto.randomUUID().replace(/-/g, "");
  const csp = policy(nonce, process.env.NODE_ENV === "development");

  // Next reads the nonce back off the REQUEST header to stamp its own inline
  // scripts. Setting it only on the response would leave those scripts
  // unnonced, and a strict script-src would then block the app's own hydration.
  const forwarded = new Headers(request.headers);
  forwarded.set("x-nonce", nonce);
  forwarded.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: forwarded } });
  response.headers.set("Content-Security-Policy", csp);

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

    Static assets are excluded because a CSP on a stylesheet accomplishes
    nothing, and `/api/*` because of the session rule above.
  */
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js).*)"],
};
