"use server";

import { revalidatePath } from "next/cache";
import { getExplicitViewer } from "@/lib/session/viewer";
import {
  adminChangeRole,
  adminClearCapability,
  adminCreateAccount,
  adminGuard,
  adminResetPassword,
  adminRevokeDevice,
  adminSetActive,
  adminSetCapability,
} from "@/lib/users/admin";
import type { FormState } from "@identipet/domain";

/**
 * Staff administration, as the console's forms submit it.
 *
 * The rules — who may do what, the self-lockout guards, the reasons and the
 * audit entries — are in `@/lib/users/admin`, shared with the field app's
 * /api/users route so the two cannot drift. These only read the form.
 *
 * getExplicitViewer, not getViewer: a Server Action is a POST endpoint, and
 * getViewer() falls back to administrator when no cookie is set.
 */

type Admin = (
  viewer: NonNullable<Awaited<ReturnType<typeof getExplicitViewer>>>,
  input: Record<string, unknown>,
) => Promise<FormState>;

async function run(formData: FormData, admin: Admin): Promise<FormState> {
  const viewer = await getExplicitViewer();
  const refused = adminGuard(viewer);
  if (refused || !viewer)
    return refused ?? { status: "error", message: "Your session is not active." };

  const result = await admin(viewer, Object.fromEntries(formData));
  if (result.status === "success") revalidatePath("/users");
  return result;
}

export async function changeRole(_prev: FormState, formData: FormData): Promise<FormState> {
  return run(formData, adminChangeRole);
}

export async function setActive(_prev: FormState, formData: FormData): Promise<FormState> {
  return run(formData, adminSetActive);
}

export async function setCapability(_prev: FormState, formData: FormData): Promise<FormState> {
  return run(formData, adminSetCapability);
}

export async function clearCapability(_prev: FormState, formData: FormData): Promise<FormState> {
  return run(formData, adminClearCapability);
}

export async function revokeTrustedDevice(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  return run(formData, adminRevokeDevice);
}

export async function createAccount(_prev: FormState, formData: FormData): Promise<FormState> {
  return run(formData, adminCreateAccount);
}

export async function resetPassword(_prev: FormState, formData: FormData): Promise<FormState> {
  return run(formData, adminResetPassword);
}
