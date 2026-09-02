import { cookies } from "next/headers";
import { store } from "@/lib/data/store";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import { getSupabaseViewer } from "./supabase-session";
import { DEV_ROLE_HEADER } from "@identipet/domain";
import type { Viewer } from "@identipet/domain";
import type { Capability, Profile, UserRole } from "@identipet/domain";

/**
 * LOCAL DEVELOPMENT SESSION — TEMPORARY.
 *
 * ⚠ This is NOT authentication. It reads an unsigned cookie to decide which
 * seeded staff member you are viewing the app as, so the role-specific screens
 * can be built and reviewed before the Supabase Auth stack is running.
 *
 * It is replaced wholesale in Chunk 10 by a real Supabase session. Two things
 * keep that swap honest:
 *
 *   1. Nothing here grants access to anything. Real authorization lives in Row
 *      Level Security, which evaluates against auth.uid() — a value this file
 *      cannot produce or forge. With the real database attached, a tampered
 *      cookie changes which menu items render and nothing else.
 *   2. It refuses to operate outside development, so it cannot survive into a
 *      deployed build even by accident.
 */

const DEV_ROLE_COOKIE = "identipet_dev_role";

/**
 * Optional: view as one SPECIFIC seeded profile rather than "whoever holds
 * this role".
 *
 * The role cookie resolves to the first profile with that role, so two staff
 * sharing a role are not separately reachable. Tests that grant or revoke a
 * capability need a subject nobody else asserts about — without one, a grant
 * made by a capability test changes what every other spec sees, because the
 * store is global and shared across parallel workers and both device projects.
 *
 * Like the role cookie, this grants nothing. It selects which seeded person
 * you are looking at; Row Level Security decides what that person may do, and
 * it evaluates auth.uid(), which no cookie here can produce.
 */
const DEV_PROFILE_COOKIE = "identipet_dev_profile";

export { DEV_SESSION_ENABLED };

const VALID_ROLES: readonly UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

function isUserRole(value: string | undefined): value is UserRole {
  return value !== undefined && (VALID_ROLES as readonly string[]).includes(value);
}

/** A seeded profile by id, or undefined. An unknown id is ignored, not an error. */
function pickById(value: string | undefined): Profile | undefined {
  if (!value) return undefined;
  return store().profiles.find((p) => p.id === value);
}

export interface SessionViewer extends Viewer {
  profile: Profile;
  isDevSession: boolean;
}

/**
 * Effective per-person permission exceptions.
 *
 * Expired grants are ignored rather than deleted: the record stays for the
 * audit trail, but it stops having effect the moment it lapses. A grant that
 * kept working past its expiry would make the expiry decorative.
 */
function grantsFor(profileId: string): Partial<Record<Capability, boolean>> {
  const now = Date.now();
  const result: Partial<Record<Capability, boolean>> = {};

  for (const grant of store().capabilityGrants) {
    if (grant.profileId !== profileId) continue;
    if (grant.expiresAt && new Date(`${grant.expiresAt}T23:59:59Z`).getTime() < now) continue;
    result[grant.capability] = grant.granted;
  }

  return result;
}

export async function getViewer(): Promise<SessionViewer | null> {
  if (!DEV_SESSION_ENABLED) {
    /*
      Supabase mode. No fallback role, deliberately.

      Everything below this branch exists to make a first visit pleasant — it
      defaults to administrator so somebody opening the app sees the whole
      interface. Against real records that convenience is the bug: an
      unauthenticated request would render as an administrator.

      So in Supabase mode there is exactly one answer, and it comes from a
      verified token and a profile row.
    */
    return getSupabaseViewer();
  }

  const cookieStore = await cookies();
  const byId = pickById(cookieStore.get(DEV_PROFILE_COOKIE)?.value);

  const raw = cookieStore.get(DEV_ROLE_COOKIE)?.value;
  const role: UserRole = isUserRole(raw) ? raw : "administrator";

  const profiles = store().profiles;
  const profile = byId ?? profiles.find((p) => p.role === role) ?? profiles[0]!;

  return {
    profile,
    role: profile.role,
    active: profile.active,
    grants: grantsFor(profile.id),
    isDevSession: true,
  };
}

/**
 * Like getViewer(), but returns null when NO explicit role cookie is present.
 *
 * getViewer() falls back to "administrator" so a developer opening the app for
 * the first time sees something useful. That default is a UI convenience and
 * must never be used to authenticate a request: applied to an API caller it
 * silently serves an unauthenticated client as an administrator.
 *
 * That is not hypothetical — /api/scan/resolve was built on getViewer() and
 * returned 200 with full administrator data to a request carrying no
 * credential at all. Use this function for anything that has to decide whether
 * a caller is authenticated.
 */
export async function getExplicitViewer(): Promise<SessionViewer | null> {
  /*
    In Supabase mode this and getViewer() are the same function, because there
    is no permissive default to distinguish them from. The distinction exists
    only to protect against the dev session's administrator fallback.
  */
  if (!DEV_SESSION_ENABLED) return getSupabaseViewer();

  const cookieStore = await cookies();

  // A profile cookie naming a real person is itself an explicit choice.
  const byId = pickById(cookieStore.get(DEV_PROFILE_COOKIE)?.value);

  const raw = cookieStore.get(DEV_ROLE_COOKIE)?.value;
  if (!byId && !isUserRole(raw)) return null;

  const profile = byId ?? store().profiles.find((p) => p.role === raw);
  if (!profile) return null;

  return {
    profile,
    role: profile.role,
    active: profile.active,
    grants: grantsFor(profile.id),
    isDevSession: true,
  };
}

/**
 * The dev session, from the `x-identipet-dev-role` header instead of a cookie.
 *
 * API callers — the mobile outbox, and the end-to-end tests — have no cookie
 * jar, so they name the role in a header. This exists so every route resolves
 * that the SAME way.
 *
 * It was previously copied into each route by hand, and every copy returned a
 * bare id-and-role with **no grants**, meaning a permission exception that
 * changed what someone could do in the browser had no effect on the API. Two
 * routes then wrote their own subtly different version of the same idea.
 *
 * Like the cookie, this grants nothing. It selects which seeded person the
 * request is attributed to. It is gated on DEV_SESSION_ENABLED and disappears
 * with the rest of the dev session when Supabase Auth lands.
 */
export function viewerFromDevHeader(headerValue: string | null): SessionViewer | null {
  if (!DEV_SESSION_ENABLED) return null;
  if (!isUserRole(headerValue ?? undefined)) return null;

  const profile = store().profiles.find((p) => p.role === headerValue);
  if (!profile) return null;

  return {
    profile,
    role: profile.role,
    active: profile.active,
    grants: grantsFor(profile.id),
    isDevSession: true,
  };
}

/**
 * The viewer for an API request: an explicit cookie, else the dev header.
 *
 * Never getViewer() — that falls back to administrator when nothing is set,
 * which on an API route serves an unauthenticated caller as an admin. That is
 * not hypothetical; it shipped once on the scan endpoint and returned 200 with
 * full administrator data to a request carrying no credential at all.
 */
export async function getApiViewer(request: {
  headers: { get(name: string): string | null };
}): Promise<SessionViewer | null> {
  return (await getExplicitViewer()) ?? viewerFromDevHeader(request.headers.get(DEV_ROLE_HEADER));
}

export { DEV_ROLE_COOKIE, DEV_PROFILE_COOKIE, VALID_ROLES };
