import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_OPTIONS,
  DEVICE_NOTICE_COOKIE,
} from "@/lib/session/device-cookie";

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

/**
 * Keep a signed-in staff member signed in.
 *
 * Writes any rotated tokens onto BOTH the outgoing response and the forwarded
 * request. The response cookie is what the browser stores for next time; the
 * request cookie is what the page being rendered on this very request reads —
 * without it, the render immediately after a refresh still sees the old token
 * and behaves as though nobody is signed in.
 */
async function refreshSupabaseSession(request: NextRequest, response: NextResponse) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  // Misconfiguration is surfaced by the page that needs the client, with a
  // message naming the missing variable. Throwing from the proxy would turn it
  // into a 500 on every route including /sign-in, which is the one page that
  // could explain the problem.
  if (!url || !anonKey) return;

  const supabase = createServerClient(url, anonKey, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value, options } of cookiesToSet) {
          request.cookies.set(name, value);
          response.cookies.set(name, value, options);
        }
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();
  const deviceId = request.cookies.get(DEVICE_COOKIE)?.value;
  // Backfill the notice for browsers already signed in at rollout.
  if (
    user &&
    deviceId &&
    /^[0-9a-f-]{36}$/i.test(deviceId) &&
    !request.cookies.has(DEVICE_NOTICE_COOKIE)
  ) {
    const { data } = await supabase.rpc("issue_browser_device_notice", { p_device: deviceId });
    if (typeof data === "string")
      response.cookies.set(DEVICE_NOTICE_COOKIE, data, DEVICE_COOKIE_OPTIONS);
  }
}

export async function proxy(request: NextRequest) {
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
  if (!DEV_SESSION_ENABLED) {
    /*
      Supabase mode. Refresh the session here, and only here.

      Access tokens are short-lived, and a Server Component cannot write
      cookies — so if the refresh happened during a page render the new tokens
      would be computed and then dropped, and the person would be signed out
      the moment the old ones expired. The proxy runs where cookies CAN be
      written, which is why this is the one place it happens.

      `getUser()` rather than `getSession()`: it verifies the token with the
      auth server instead of trusting whatever is in the cookie, and the
      verification is what triggers the refresh.
    */
    await refreshSupabaseSession(request, response);
    return response;
  }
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
