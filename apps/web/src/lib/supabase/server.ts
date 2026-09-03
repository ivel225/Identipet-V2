import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";

/**
 * The Supabase client for a request, carrying the signed-in user's session.
 *
 * This uses the ANON key, and that is the whole point. Every query made
 * through it arrives at PostgreSQL as the `authenticated` role with the user's
 * JWT attached, so `auth.uid()` resolves and every policy in migration 004
 * applies. It is the client that is SUPPOSED to be refused things.
 *
 * The alternative — a service-role client doing the reading, with the
 * application deciding what to show — would make Row Level Security
 * decorative. Every policy would pass, every capability check would be
 * TypeScript again, and the layer the pilot's privacy actually rests on would
 * be bypassed by its only caller. The whole reason for running the policy
 * matrix was to stop treating that layer as theoretical.
 *
 * `import "server-only"` makes the boundary a build error rather than a
 * convention: importing this from a client component fails the build instead
 * of quietly shipping.
 */
/**
 * The access token on this request, if it carries one instead of a cookie.
 *
 * The mobile outbox has no cookie jar. It signs in against GoTrue and sends
 * `Authorization: Bearer <access_token>`, which is the standard Supabase
 * arrangement — the same JWT the browser keeps in a cookie, presented in the
 * header instead.
 *
 * Reading it here rather than threading it through every call site is what
 * keeps the repository and write seams unaware of which kind of caller they
 * are serving. The alternative was passing a client into every function in
 * `repository.supabase.ts`, and a single one of those left on the cookie path
 * would have quietly read nothing at all for a device — RLS refusing an
 * anonymous request looks exactly like an empty register.
 *
 * `headers()` throws outside a request scope, which is the correct answer: a
 * client built with no request to belong to should not exist.
 */
export async function bearerToken(): Promise<string | null> {
  const header = (await headers()).get("authorization");
  if (!header) return null;

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

/**
 * @param explicitToken Identify as this token rather than the request's own.
 *
 * Only the device sign-in route passes it, having just minted a token that is
 * not on the incoming request. Everything else leaves it undefined and is
 * identified by the Authorization header or the cookie jar, in that order.
 */
export async function createClient(explicitToken?: string) {
  const cookieStore = await cookies();
  const token = explicitToken ?? (await bearerToken());

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!url || !anonKey) {
    /*
      Fail loudly and specifically. A missing URL surfaces otherwise as a fetch
      error against `undefined/rest/v1/...`, which reads like a network problem
      and sends the next person looking at the wrong layer.
    */
    throw new Error(
      "Supabase is not configured. NEXT_PUBLIC_SUPABASE_URL and " +
        "NEXT_PUBLIC_SUPABASE_ANON_KEY must be set — copy apps/web/.env.example " +
        "to .env.local and fill in the values from `npx supabase status`.",
    );
  }

  return createServerClient(url, anonKey, {
    /*
      A bearer token, when the request carries one, wins over the cookie jar.

      Still the ANON key underneath: the token identifies WHO is asking, and
      the anon key is what makes PostgreSQL treat the request as
      `authenticated` rather than as the service role. So `auth.uid()` resolves
      to the device's staff member and every policy applies exactly as it does
      for a browser. A service-role client for devices would have been simpler
      and would have made the whole policy matrix decorative for the one caller
      that is out in the field.
    */
    global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    cookies: {
      getAll() {
        /*
          A bearer request presents no cookie session, and must not inherit one.

          Without this, a device request arriving at a browser-shaped runtime
          could pick up whatever session cookies happened to be attached and be
          attributed to the wrong person. Returning nothing makes the token the
          only credential such a request has.
        */
        if (token) return [];
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          /*
            Server Components cannot set cookies. That is expected here and not
            an error: the session is refreshed in the proxy, which runs where
            cookies CAN be written, so a read rendering a page has nothing to
            do. Swallowing it in a Server Action or Route Handler would be a
            real bug, but those paths can write and never reach this branch.
          */
        }
      },
    },
  });
}
