"use server";

import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { DEV_ROLE_COOKIE, DEV_SESSION_ENABLED, VALID_ROLES } from "@/lib/session/viewer";
import type { UserRole } from "@/lib/domain/types";

/**
 * Switches which seeded staff member the local app renders as.
 *
 * Development affordance only — see the warning in lib/session/viewer.ts. It
 * refuses outright outside development, and it grants nothing: with the real
 * database attached, Row Level Security still evaluates against auth.uid(),
 * which this cookie cannot influence.
 */
export async function setDevRole(formData: FormData): Promise<void> {
  if (!DEV_SESSION_ENABLED) return;

  const requested = formData.get("role");
  if (typeof requested !== "string") return;
  if (!(VALID_ROLES as readonly string[]).includes(requested)) return;

  const store = await cookies();
  store.set(DEV_ROLE_COOKIE, requested as UserRole, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });

  revalidatePath("/", "layout");
}
