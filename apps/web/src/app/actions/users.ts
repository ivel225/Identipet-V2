"use server";

import { revalidatePath } from "next/cache";
import { getProfile } from "@/lib/data/repository";
import type { Capability } from "@identipet/domain";
import {
  createStaffAccount,
  removeCapabilityGrant,
  resetStaffPassword,
  revokeDevice,
  setProfileActive,
  setProfileRole,
  upsertCapabilityGrant,
} from "@/lib/data/writes";
import { actorFrom, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import {
  ROLE_LABELS,
  activationSchema,
  can,
  capabilityGrantSchema,
  fieldErrorsFrom,
  passwordResetSchema,
  roleChangeSchema,
  staffAccountSchema,
  type FormState,
} from "@identipet/domain";

/**
 * Staff administration: roles, activation, and per-person permission
 * exceptions.
 *
 * TWO GUARDS THAT MATTER MORE THAN THE FEATURE
 *
 * An administrator cannot deactivate themselves, demote themselves, or revoke
 * their own manage_users. Not because it would be catastrophic — another
 * administrator could undo it — but because with a single administrator, which
 * is the realistic state of a pilot, it locks the entire office out of user
 * administration with no path back that does not involve someone editing the
 * database by hand.
 *
 * Every change carries a mandatory reason and is audited. A permission
 * exception with no stated reason is indistinguishable from a mistake six
 * months later, and "who gave this person export access" is exactly the
 * question an audit asks.
 */

async function guard(): Promise<
  | { ok: true; viewer: NonNullable<Awaited<ReturnType<typeof getExplicitViewer>>> }
  | { ok: false; state: FormState }
> {
  /*
    getExplicitViewer, not getViewer.

    A Server Action is a POST endpoint. getViewer() falls back to administrator
    when no cookie is set — harmless while rendering a page for someone who has
    just arrived, and not harmless on something that mutates. Two API routes
    were found serving the whole register to anonymous callers for exactly this
    reason; actions are the same shape with writes attached.

    A real browser always has the cookie by the time it can submit anything:
    proxy.ts mints it on the navigation that delivered the form.
  */
  const viewer = await getExplicitViewer();

  if (!viewer || !viewer.active) {
    return { ok: false, state: { status: "error", message: "Your session is not active." } };
  }
  if (!can(viewer, "manage_users")) {
    return {
      ok: false,
      state: { status: "error", message: "You do not have permission to administer staff." },
    };
  }
  return { ok: true, viewer };
}

export async function changeRole(_prev: FormState, formData: FormData): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = roleChangeSchema.safeParse({
    profileId: String(formData.get("profileId") ?? ""),
    role: String(formData.get("role") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, role, reason } = parsed.data;

  if (profileId === allowed.viewer.profile.id && role !== "administrator") {
    return {
      status: "error",
      message:
        "You cannot demote yourself. With one administrator this would lock the office out of user administration entirely.",
    };
  }

  const profile = await getProfile(profileId);
  if (!profile) return { status: "error", message: "That staff record could not be found." };

  const previous = profile.role;
  if (previous === role) {
    return { status: "error", message: `${profile.displayName} already holds that role.` };
  }

  /*
    The audit entry goes IN with the change, not after it. Checklist item 22:
    two round trips meant a transient failure of the second left an unexplained
    permission change -- the worst case an audit trail exists to catch. The
    write also decides the entity table and row, so a role change cannot be
    filed against the wrong one.
  */
  const changed = await setProfileRole(profileId, role, {
    actor: actorFrom(allowed.viewer),
    action: "user.role_changed",
    reason,
    changes: [{ field: "role", before: previous, after: role }],
  });
  if (!changed.ok) {
    return { status: "error", message: "That staff record could not be found." };
  }

  revalidatePath("/users");
  return { status: "success", message: `${profile.displayName} is now ${role.replace("_", " ")}.` };
}

export async function setActive(_prev: FormState, formData: FormData): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = activationSchema.safeParse({
    profileId: String(formData.get("profileId") ?? ""),
    active: formData.get("active") === "true",
    reason: String(formData.get("reason") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, active, reason } = parsed.data;

  if (profileId === allowed.viewer.profile.id && !active) {
    return {
      status: "error",
      message: "You cannot deactivate your own account.",
    };
  }

  const profile = await getProfile(profileId);
  if (!profile) return { status: "error", message: "That staff record could not be found." };
  if (profile.active === active) {
    return { status: "error", message: "That account is already in that state." };
  }

  const changed = await setProfileActive(profileId, active, {
    actor: actorFrom(allowed.viewer),
    action: active ? "user.activated" : "user.deactivated",
    reason,
    changes: [{ field: "active", before: String(!active), after: String(active) }],
  });
  if (!changed.ok) {
    return { status: "error", message: "That staff record could not be found." };
  }

  revalidatePath("/users");
  return {
    status: "success",
    message: active
      ? `${profile.displayName} can sign in again.`
      : // Deactivation, not deletion: audit and scan history reference this row.
        `${profile.displayName} is deactivated. Their history is retained.`,
  };
}

export async function setCapability(_prev: FormState, formData: FormData): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = capabilityGrantSchema.safeParse({
    profileId: String(formData.get("profileId") ?? ""),
    capability: String(formData.get("capability") ?? ""),
    granted: formData.get("granted") === "true",
    reason: String(formData.get("reason") ?? ""),
    expiresAt: String(formData.get("expiresAt") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, capability, granted, reason, expiresAt } = parsed.data;

  if (profileId === allowed.viewer.profile.id && capability === "manage_users" && !granted) {
    return {
      status: "error",
      message: "You cannot revoke your own user-administration permission.",
    };
  }

  const profile = await getProfile(profileId);
  if (!profile) return { status: "error", message: "That staff record could not be found." };

  // One exception per person per capability, matching the UNIQUE constraint in
  // migration 001. A second grant replaces the first rather than stacking.
  const written = await upsertCapabilityGrant(
    { profileId, capability, granted, reason, expiresAt },
    {
      actor: actorFrom(allowed.viewer),
      action: granted ? "capability.granted" : "capability.revoked",
      reason,
      changes: [
        { field: "capability", before: null, after: capability },
        { field: "granted", before: null, after: String(granted) },
        { field: "expiresAt", before: null, after: expiresAt ?? "no expiry" },
      ],
    },
  );

  if (!written.ok) {
    return { status: "error", message: "That exception could not be recorded." };
  }

  revalidatePath("/users");
  return {
    status: "success",
    message: granted
      ? `${profile.displayName} now holds ${capability}.`
      : `${capability} withheld from ${profile.displayName}.`,
  };
}

export async function clearCapability(_prev: FormState, formData: FormData): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const profileId = String(formData.get("profileId") ?? "");
  const capability = String(formData.get("capability") ?? "");

  /*
    BOTH action names go in and the WRITE picks. Removing a grant reads as a
    revocation and removing a withholding as a restoration, and which one it is
    is only known while deleting the row -- reading it first leaves a gap in
    which the flag can change, and the entry would then name the wrong
    direction. A rare wrong answer in an audit trail is worse than a common
    one, because nobody is looking for it.
  */
  const removal = await removeCapabilityGrant(profileId, capability as Capability, {
    actor: actorFrom(allowed.viewer),
    actionIfGranted: "capability.revoked",
    actionIfWithheld: "capability.granted",
    reason: "Exception removed; the role default applies again.",
    changes: [{ field: "capability", before: capability, after: "role default" }],
  });
  if (!removal.ok) return { status: "error", message: "That exception no longer exists." };

  revalidatePath("/users");
  return { status: "success", message: "Exception removed. The role default applies again." };
}

/**
 * Cut a device off.
 *
 * The middle of a feature whose two ends existed for months: the table has
 * been there since migration 003, the service worker has a purge handler built
 * for exactly this, and nothing connected them. HANDOFF §10.9 recorded that as
 * worse than an obvious gap, because the schema read as though it worked.
 *
 * What revocation buys, precisely: the device's NEXT request is refused and
 * its cached pages are purged. There is no push channel in a localhost pilot,
 * so a revoked phone sitting switched off in a drawer keeps what it has until
 * somebody opens it. That is the difference between "revoked" and "wiped", and
 * it is worth saying out loud to whoever is told this feature exists.
 *
 * The reason is OPTIONAL, and used to be required. "Which phone was cut off"
 * is answerable from the row; "why" only if somebody wrote it down — but a
 * three-character minimum bought "xxx" rather than an explanation, and an
 * administrator cutting off a handset in a hurry should not be blocked by a
 * field. Given one, it goes on the audit entry; left empty, the entry records
 * the revocation with no reason rather than a made-up one.
 */
export async function revokeTrustedDevice(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const deviceId = String(formData.get("deviceId") ?? "");
  const typed = String(formData.get("reason") ?? "").trim();

  const outcome = await revokeDevice(deviceId, typed === "" ? null : typed);
  if (!outcome.ok) {
    /*
      One message for every failure, matching `revoke_device`'s own reasoning:
      no such device, somebody else's, and already revoked are not told apart,
      because whether a device id exists is not something a caller who cannot
      see it is entitled to learn.
    */
    return { status: "error", message: "That device is not one this account can revoke." };
  }

  /*
    No audit entry HERE. `revoke_device` writes it inside the same transaction
    as the revocation, which is the point of the function — an entry written
    from this side could succeed while the revocation rolled back, or the
    reverse, and either leaves the trail disagreeing with the register.
  */
  revalidatePath("/users");
  return {
    status: "success",
    message:
      "Device revoked. Its next request is refused and its cached pages are purged; " +
      "a device that stays switched off keeps what it has until it is opened.",
  };
}

/**
 * Create a staff account.
 *
 * This is the action the sign-in page has always promised — "accounts are
 * created by an administrator" — and which, until now, no administrator could
 * actually perform. Adding the fifth member of the office meant editing
 * `supabase/seed.sql` or opening Supabase Studio, neither of which is a thing
 * a City Veterinary Office should have to do to hire somebody.
 *
 * The password is generated, returned once, and never stored by this
 * application: `auth.users.encrypted_password` holds the bcrypt digest and
 * that is the only copy. It is deliberately absent from the audit entry —
 * "who created this account, when, and why" is what an audit needs, and the
 * credential itself would turn the log into the thing worth stealing.
 */
export async function createAccount(_prev: FormState, formData: FormData): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = staffAccountSchema.safeParse({
    email: String(formData.get("email") ?? ""),
    displayName: String(formData.get("displayName") ?? ""),
    role: String(formData.get("role") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { email, displayName, role, reason } = parsed.data;

  const created = await createStaffAccount({ email, displayName, role });
  if (!created.ok) {
    return {
      status: "error",
      message:
        created.reason === "refused"
          ? created.message
          : "That account could not be created. Try again.",
    };
  }

  const { profile, temporaryPassword } = created.value;

  await record({
    actor: actorFrom(allowed.viewer),
    action: "user.account_created",
    entityTable: "profiles",
    entityId: profile.id,
    reason,
    /*
      The email and role are recorded; the password is not, and must never be.
      An audit log that carries credentials is a credential store with worse
      access control than the one it is auditing.
    */
    changes: [
      { field: "email", before: null, after: email },
      { field: "role", before: null, after: role },
    ],
  });

  revalidatePath("/users");

  return {
    status: "success",
    message: `${displayName} can now sign in as ${ROLE_LABELS[role].toLowerCase()}.`,
    oneTimeSecret: {
      label: `One-time password for ${email}`,
      value: temporaryPassword,
    },
  };
}

/**
 * Reset somebody else's password.
 *
 * For the ordinary case — a staff member who cannot get in — and the urgent
 * one, where somebody else may have had the old password. Supabase Auth
 * revokes the account's existing sessions when the password changes, so this
 * also signs that person out of every device they are on, which is the
 * behaviour the urgent case needs.
 *
 * An administrator may reset their own password here too. There is no
 * self-guard on this one, unlike demotion and deactivation: resetting your own
 * password locks nobody out, because the new one is on the screen in front of
 * you.
 */
export async function resetPassword(_prev: FormState, formData: FormData): Promise<FormState> {
  const allowed = await guard();
  if (!allowed.ok) return allowed.state;

  const parsed = passwordResetSchema.safeParse({
    profileId: String(formData.get("profileId") ?? ""),
    reason: String(formData.get("reason") ?? ""),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, reason } = parsed.data;

  const profile = await getProfile(profileId);
  if (!profile) return { status: "error", message: "That staff record could not be found." };

  const reset = await resetStaffPassword(profileId);
  if (!reset.ok) {
    return {
      status: "error",
      message: reset.reason === "refused" ? reset.message : "That staff record could not be found.",
    };
  }

  await record({
    actor: actorFrom(allowed.viewer),
    action: "user.password_reset",
    entityTable: "profiles",
    entityId: profileId,
    reason,
    // No before, no after: there is nothing about a password that belongs here.
    changes: [{ field: "password", before: null, after: "reset" }],
  });

  revalidatePath("/users");

  return {
    status: "success",
    message: `${profile.displayName} has been signed out everywhere and needs the password below.`,
    oneTimeSecret: {
      label: `One-time password for ${profile.displayName}`,
      value: reset.value,
    },
  };
}
