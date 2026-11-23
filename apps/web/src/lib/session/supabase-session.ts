import "server-only";

import { bearerToken, createClient } from "@/lib/supabase/server";
import { deviceIsTrusted } from "./device";
import { isGrantExpired } from "@identipet/domain";
import type { Capability, Profile, UserRole } from "@identipet/domain";

/**
 * The signed-in staff member, from Supabase Auth and their profile row.
 *
 * This replaces the development session entirely when
 * `IDENTIPET_DATA_SOURCE=supabase`. There is no fallback and no default role:
 * a request with no valid session is nobody, and every caller must handle
 * that. The dev session's convenience — defaulting to administrator so a first
 * visit shows something — is exactly the behaviour that must not survive
 * contact with real records.
 *
 * ## Why the profile is read, not trusted from the JWT
 *
 * The token carries a user id and nothing this application should act on. Role
 * and active status live in `public.profiles`, are changed by administrators
 * through an audited path, and are read fresh on every request — so
 * deactivating somebody takes effect on their next request rather than
 * whenever their token happens to expire.
 *
 * That read goes through the user's own client, so `profiles_self_read` and
 * `profiles_staff_read` apply. A deactivated account is not active staff, its
 * own row is still visible to it by `id = auth.uid()`, and `active: false`
 * then fails every capability check downstream.
 */

export interface SupabaseViewer {
  profile: Profile;
  role: UserRole;
  active: boolean;
  grants: Partial<Record<Capability, boolean>>;
  isDevSession: false;
}

interface GrantRow {
  capability: Capability;
  granted: boolean;
  expires_at: string | null;
}

/**
 * Effective per-person permission exceptions.
 *
 * Expiry is applied here as well as in the database, and both are deliberate.
 * The policies evaluate it so a lapsed grant cannot be used; this evaluates it
 * so the interface stops offering the control at the same moment. If the two
 * ever disagree the database wins, which is the correct direction — a button
 * that is offered and refused is a bug, a button that is hidden and would have
 * been allowed is a smaller one.
 *
 * That paragraph was true and the code under it was not. It appended
 * `T23:59:59Z` to the stored value, which works on a bare date and is what the
 * fixture store held — but PostgREST returns a full timestamp, so the
 * expression became `"2026-09-04T00:00:00+00:00T23:59:59Z"`, an Invalid Date,
 * and `NaN < now` is false. Every dated exception was therefore treated here as
 * having no expiry at all, permanently, while the database went on enforcing
 * one. The /users screen listed a permission against somebody's name for as
 * long as the grant row existed, and every request that used it was refused.
 *
 * The rule now lives in `isGrantExpired`, asked by this and by the fixture
 * session, so there is one answer rather than two implementations of a
 * sentence.
 */
function effectiveGrants(rows: GrantRow[]): Partial<Record<Capability, boolean>> {
  const now = Date.now();
  const result: Partial<Record<Capability, boolean>> = {};

  for (const row of rows) {
    if (isGrantExpired(row.expires_at, now)) continue;
    result[row.capability] = row.granted;
  }

  return result;
}

/**
 * @param explicitToken A token to resolve INSTEAD of the request's own.
 *
 * Exists for one caller: the device sign-in route, which has just minted a
 * token that is not on the incoming request — the caller was signing in, so it
 * had no Authorization header to carry. Passing it means that route resolves a
 * viewer the same way every other endpoint does, rather than reading
 * `profiles` itself and computing capabilities a second way that could then
 * disagree with what the next request grants.
 */
export async function getSupabaseViewer(explicitToken?: string): Promise<SupabaseViewer | null> {
  const supabase = await createClient(explicitToken);

  /*
    getUser(), never getSession().

    getSession() returns whatever is in the cookie without asking anyone
    whether it is still valid — a revoked or expired token still produces a
    plausible-looking user object. getUser() verifies against the auth server.
    On a page that decides what a staff member may see, the difference is the
    whole point.

    The token is passed explicitly when the request carries one. A device has
    no cookie session for the client to read, so the no-argument form would
    find nothing and report every authenticated device as nobody — and it
    would do so by returning null, which is indistinguishable from a genuinely
    unauthenticated caller. Passing it also keeps the verification: getUser
    with a token still asks the auth server whether that token is live.
  */
  const token = explicitToken ?? (await bearerToken());
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser(token ?? undefined);

  if (error || !user) return null;

  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("id, display_name, role, active, created_at")
    .eq("id", user.id)
    .maybeSingle();

  /*
    A valid token with no profile row is not a staff member. It happens when an
    auth user was created without the matching profile — and treating it as
    "some kind of user" would let an account with no role through to pages that
    then have to guess. Nobody is the safe answer.
  */
  if (profileError || !profile) return null;

  /*
    And the DEVICE this browser is on has not been cut off.

    Checked here rather than in the proxy so every reader of a session goes
    through it — pages, Server Actions and API routes alike — for the reason
    `getApiViewer` exists: a check that lives in one layer is a check the next
    caller forgets. A request with no device cookie is allowed, which is what
    keeps the field app's bearer-token callers working; see `device.ts`.

    A revoked device is NOBODY, not a signed-in person with fewer permissions.
    Anything softer would mean deciding, screen by screen, what a cut-off phone
    may still see — and the answer is nothing.

    Asked only for a COOKIE session. A device is a browser; a bearer-token
    caller has no device row, and reading the cookie on a token request meant
    judging one person's session against another person's phone — see
    `device.ts`, where the first version of this got it wrong in exactly that
    way.
  */
  if (!token && (!profile.active || !(await deviceIsTrusted()))) return null;

  const { data: grants } = await supabase
    .from("profile_capability_grants")
    .select("capability, granted, expires_at")
    .eq("profile_id", user.id);

  return {
    profile: {
      id: profile.id,
      displayName: profile.display_name,
      role: profile.role,
      active: profile.active,
      createdAt: profile.created_at,
    },
    role: profile.role,
    active: profile.active,
    grants: effectiveGrants((grants ?? []) as GrantRow[]),
    isDevSession: false,
  };
}
