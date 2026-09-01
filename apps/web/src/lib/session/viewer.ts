import { cookies } from "next/headers";
import { store } from "@/lib/data/store";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";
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

export { DEV_SESSION_ENABLED };

const VALID_ROLES: readonly UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

function isUserRole(value: string | undefined): value is UserRole {
  return value !== undefined && (VALID_ROLES as readonly string[]).includes(value);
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
    // Real session lookup lands here in Chunk 10.
    return null;
  }

  const cookieStore = await cookies();
  const raw = cookieStore.get(DEV_ROLE_COOKIE)?.value;
  const role: UserRole = isUserRole(raw) ? raw : "administrator";

  const profiles = store().profiles;
  const profile = profiles.find((p) => p.role === role) ?? profiles[0]!;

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
  if (!DEV_SESSION_ENABLED) return null;

  const cookieStore = await cookies();
  const raw = cookieStore.get(DEV_ROLE_COOKIE)?.value;
  if (!isUserRole(raw)) return null;

  const profile = store().profiles.find((p) => p.role === raw);
  if (!profile) return null;

  return {
    profile,
    role: profile.role,
    active: profile.active,
    grants: grantsFor(profile.id),
    isDevSession: true,
  };
}

export { DEV_ROLE_COOKIE, VALID_ROLES };
