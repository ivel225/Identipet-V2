import "server-only";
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
import type { SessionViewer } from "@/lib/session/viewer";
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
 * Staff administration, once, for both apps.
 *
 * The console's server actions and the field app's /api/users route both call
 * these. They used to live inside the actions, and a phone route would have had
 * to copy them — two copies of "an administrator cannot demote themselves" is
 * one copy that eventually forgets. So the rules live here and the two entry
 * points only translate their input: FormData on one side, JSON on the other.
 *
 * TWO GUARDS THAT MATTER MORE THAN THE FEATURE
 *
 * An administrator cannot deactivate themselves, demote themselves, or revoke
 * their own manage_users. With a single administrator — the realistic state of
 * a pilot — any of those locks the whole office out of user administration.
 *
 * Every change carries a mandatory reason and is audited.
 */

type Input = Record<string, unknown>;
const text = (value: unknown) =>
  typeof value === "string" ? value : value == null ? "" : String(value);
const flag = (value: unknown) => value === true || value === "true";

/** Refusal for anybody who may not administer staff, or null to proceed. */
export function adminGuard(viewer: SessionViewer | null): FormState | null {
  if (!viewer || !viewer.active) return { status: "error", message: "Your session is not active." };
  if (!can(viewer, "manage_users")) {
    return { status: "error", message: "You do not have permission to administer staff." };
  }
  return null;
}

export async function adminChangeRole(viewer: SessionViewer, input: Input): Promise<FormState> {
  const parsed = roleChangeSchema.safeParse({
    profileId: text(input.profileId),
    role: text(input.role),
    reason: text(input.reason),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, role, reason } = parsed.data;

  if (profileId === viewer.profile.id && role !== "administrator") {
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
    actor: actorFrom(viewer),
    action: "user.role_changed",
    reason,
    changes: [{ field: "role", before: previous, after: role }],
  });
  if (!changed.ok) {
    return { status: "error", message: "That staff record could not be found." };
  }

  return { status: "success", message: `${profile.displayName} is now ${role.replace("_", " ")}.` };
}

export async function adminSetActive(viewer: SessionViewer, input: Input): Promise<FormState> {
  const parsed = activationSchema.safeParse({
    profileId: text(input.profileId),
    active: flag(input.active),
    reason: text(input.reason),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, active, reason } = parsed.data;

  if (profileId === viewer.profile.id && !active) {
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
    actor: actorFrom(viewer),
    action: active ? "user.activated" : "user.deactivated",
    reason,
    changes: [{ field: "active", before: String(!active), after: String(active) }],
  });
  if (!changed.ok) {
    return { status: "error", message: "That staff record could not be found." };
  }

  return {
    status: "success",
    message: active
      ? `${profile.displayName} can sign in again.`
      : // Deactivation, not deletion: audit and scan history reference this row.
        `${profile.displayName} is deactivated. Their history is retained.`,
  };
}

export async function adminSetCapability(viewer: SessionViewer, input: Input): Promise<FormState> {
  const parsed = capabilityGrantSchema.safeParse({
    profileId: text(input.profileId),
    capability: text(input.capability),
    granted: flag(input.granted),
    reason: text(input.reason),
    expiresAt: text(input.expiresAt),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, capability, granted, reason, expiresAt } = parsed.data;

  if (profileId === viewer.profile.id && capability === "manage_users" && !granted) {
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
      actor: actorFrom(viewer),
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

  return {
    status: "success",
    message: granted
      ? `${profile.displayName} now holds ${capability}.`
      : `${capability} withheld from ${profile.displayName}.`,
  };
}

export async function adminClearCapability(
  viewer: SessionViewer,
  input: Input,
): Promise<FormState> {
  const profileId = text(input.profileId);
  const capability = text(input.capability);

  /*
    BOTH action names go in and the WRITE picks. Removing a grant reads as a
    revocation and removing a withholding as a restoration, and which one it is
    is only known while deleting the row -- reading it first leaves a gap in
    which the flag can change, and the entry would then name the wrong
    direction. A rare wrong answer in an audit trail is worse than a common
    one, because nobody is looking for it.
  */
  const removal = await removeCapabilityGrant(profileId, capability as Capability, {
    actor: actorFrom(viewer),
    actionIfGranted: "capability.revoked",
    actionIfWithheld: "capability.granted",
    reason: "Exception removed; the role default applies again.",
    changes: [{ field: "capability", before: capability, after: "role default" }],
  });
  if (!removal.ok) return { status: "error", message: "That exception no longer exists." };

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
export async function adminRevokeDevice(viewer: SessionViewer, input: Input): Promise<FormState> {
  const deviceId = text(input.deviceId);
  const typed = text(input.reason).trim();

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
export async function adminCreateAccount(viewer: SessionViewer, input: Input): Promise<FormState> {
  const parsed = staffAccountSchema.safeParse({
    email: text(input.email),
    displayName: text(input.displayName),
    role: text(input.role),
    reason: text(input.reason),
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
    actor: actorFrom(viewer),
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
 * one, where somebody else may have had the old password. The reset ends every
 * existing sign-in of that person (`end_user_sessions`, migration 051), which
 * is the behaviour the urgent case needs.
 *
 * Not for your own account. Ending every sign-in includes the one showing you
 * the new password, so the page would sign you out before you could read it.
 * Your own password is changed on the account page, with your current one.
 */
export async function adminResetPassword(viewer: SessionViewer, input: Input): Promise<FormState> {
  const parsed = passwordResetSchema.safeParse({
    profileId: text(input.profileId),
    reason: text(input.reason),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: "Check the highlighted fields.",
      fieldErrors: fieldErrorsFrom(parsed.error),
    };
  }

  const { profileId, reason } = parsed.data;

  // Compared case-insensitively: an id in capitals names the same account.
  if (viewer.profile.id.toLowerCase() === profileId.toLowerCase()) {
    return {
      status: "error",
      message: "To change your own password, use Change your password on your account page.",
    };
  }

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
    actor: actorFrom(viewer),
    action: "user.password_reset",
    entityTable: "profiles",
    entityId: profileId,
    reason,
    // No before, no after: there is nothing about a password that belongs here.
    changes: [{ field: "password", before: null, after: "reset" }],
  });

  return {
    status: "success",
    message: reset.value.signedOutEverywhere
      ? `${profile.displayName} has been signed out everywhere and needs the password below.`
      : `${profile.displayName} needs the password below. Their other sign-ins could not be ended — deactivate the account if someone else may be using it.`,
    oneTimeSecret: {
      label: `One-time password for ${profile.displayName}`,
      value: reset.value.password,
    },
  };
}
