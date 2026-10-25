"use server";

import { changeOwnPassword } from "@/lib/data/writes";
import { actorFrom, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import { fieldErrorsFrom, passwordChangeSchema, type FormState } from "@identipet/domain";

/**
 * Your own account.
 *
 * Separate from `users.ts` because the authorization is the opposite shape.
 * That file gates everything on `manage_users` — one person acting on
 * another's account. This one is gated on nothing except being signed in,
 * because it can only ever act on the caller: `auth.updateUser` uses the
 * request's own token, so there is no id to pass and none to get wrong.
 *
 * It exists because the interface was telling people to do something they
 * could not. An administrator creating an account or resetting a password is
 * shown a one-time password and told the staff member should change it once
 * they are in — and until this, there was nowhere to change it. A temporary
 * password that cannot be replaced is a permanent one that several people have
 * seen.
 */
export async function changePassword(_prev: FormState, formData: FormData): Promise<FormState> {
  /*
    getExplicitViewer, for the reason every other action uses it: a Server
    Action is a POST endpoint, and getViewer() falls back to administrator when
    no cookie is set. There is no capability check below, so this is the only
    thing standing between an anonymous caller and a password change.
  */
  const viewer = await getExplicitViewer();
  if (!viewer || !viewer.active) {
    return { status: "error", message: "Your session is not active. Sign in again." };
  }

  const parsed = passwordChangeSchema.safeParse({
    currentPassword: String(formData.get("currentPassword") ?? ""),
    newPassword: String(formData.get("newPassword") ?? ""),
    confirmPassword: String(formData.get("confirmPassword") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const changed = await changeOwnPassword(parsed.data.currentPassword, parsed.data.newPassword);
  if (!changed.ok) {
    return {
      status: "error",
      message: changed.reason === "refused" ? changed.message : "That password could not be set.",
    };
  }

  await record({
    actor: actorFrom(viewer),
    action: "user.password_changed",
    entityTable: "profiles",
    entityId: viewer.profile.id,
    // No reason field on this form, and none needed: see the schema's note.
    reason: "The account holder changed their own password.",
    // Nothing about the password itself, in either direction.
    changes: [{ field: "password", before: null, after: "changed" }],
  });

  return {
    status: "success",
    message: "Your password has been changed. Other devices signed in as you have been signed out.",
  };
}
