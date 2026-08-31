import { cookies } from "next/headers";
import { PROFILES } from "@/lib/data/fixtures";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import type { Viewer } from "@/lib/domain/capabilities";
import type { Profile, UserRole } from "@/lib/domain/types";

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

export async function getViewer(): Promise<SessionViewer | null> {
  if (!DEV_SESSION_ENABLED) {
    // Real session lookup lands here in Chunk 10.
    return null;
  }

  const store = await cookies();
  const raw = store.get(DEV_ROLE_COOKIE)?.value;
  const role: UserRole = isUserRole(raw) ? raw : "administrator";

  const profile = PROFILES.find((p) => p.role === role) ?? PROFILES[0]!;

  return {
    profile,
    role: profile.role,
    active: profile.active,
    grants: {},
    isDevSession: true,
  };
}

export { DEV_ROLE_COOKIE, VALID_ROLES };
