import "server-only";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";

/**
 * A client that bypasses Row Level Security entirely.
 *
 * ⚠ THIS IS A ROOT CREDENTIAL. Read the constraints before adding a caller.
 *
 * The service-role key defeats every policy in migration 004. That is not a
 * bug in the key — it is what the key is for, and it is why this module exists
 * separately from `server.ts` rather than as an option on it. A boolean
 * parameter deciding whether to bypass security is a boolean somebody
 * eventually passes `true` to by accident.
 *
 * Legitimate callers, and the test that distinguishes them: an operation that
 * has NO authenticated user and must still happen.
 *
 *   * Seeding local development accounts, which have to exist before anyone
 *     can sign in to become them.
 *   * Creating a staff member's `auth.users` row, which Supabase Auth owns and
 *     no application role may write — the policy matrix proves an
 *     administrator is refused there.
 *   * Publishing sanitized bytes to the private pet photo bucket. Staff
 *     cannot write objects there directly. Reads, linking and cleanup use the
 *     request's authenticated client and keep their database policies.
 *
 * NOT a legitimate caller: anything that "needs to see all the rows". If a
 * signed-in user cannot read something they should be able to read, the fix is
 * a policy, not this module. Reaching for the service role to make a page work
 * turns Row Level Security into decoration, silently, with no failing test.
 *
 * Two guards stand behind that:
 *
 *   * `import "server-only"` turns a client import into a build error.
 *   * `pnpm check:bundle` scans every emitted asset for a JWT whose payload
 *     claims the service_role, decoding it rather than searching for the word —
 *     which is how it catches a key inlined under an innocent name.
 */
export function createAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceKey) {
    throw new Error(
      "The admin client needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY. " +
        "The service-role key is SERVER-ONLY and must never be given a NEXT_PUBLIC_ prefix.",
    );
  }

  /*
    No session persistence and no auto-refresh. This client has no user and
    never should: persisting a "session" for a root credential invites it to be
    reused across requests as though it were somebody.
  */
  return createSupabaseClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
