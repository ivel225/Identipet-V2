import "server-only";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";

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
export async function createClient() {
  const cookieStore = await cookies();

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
    cookies: {
      getAll() {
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
