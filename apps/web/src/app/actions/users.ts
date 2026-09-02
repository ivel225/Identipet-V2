"use server";

import { revalidatePath } from "next/cache";
import { getProfile } from "@/lib/data/repository";
import type { Capability } from "@identipet/domain";
import {
  removeCapabilityGrant,
  setProfileActive,
  setProfileRole,
  upsertCapabilityGrant,
} from "@/lib/data/writes";
import { actorFrom, record } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import {
  activationSchema,
  can,
  capabilityGrantSchema,
  fieldErrorsFrom,
  roleChangeSchema,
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

  const changed = await setProfileRole(profileId, role);
  if (!changed.ok) {
    return { status: "error", message: "That staff record could not be found." };
  }

  await record({
    actor: actorFrom(allowed.viewer),
    action: "user.role_changed",
    entityTable: "profiles",
    entityId: profileId,
    reason,
    changes: [{ field: "role", before: previous, after: role }],
  });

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

  const changed = await setProfileActive(profileId, active);
  if (!changed.ok) {
    return { status: "error", message: "That staff record could not be found." };
  }

  await record({
    actor: actorFrom(allowed.viewer),
    action: active ? "user.activated" : "user.deactivated",
    entityTable: "profiles",
    entityId: profileId,
    reason,
    changes: [{ field: "active", before: String(!active), after: String(active) }],
  });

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
  const written = await upsertCapabilityGrant({
    profileId,
    capability,
    granted,
    reason,
    expiresAt,
  });

  if (!written.ok) {
    return { status: "error", message: "That exception could not be recorded." };
  }

  await record({
    actor: actorFrom(allowed.viewer),
    action: granted ? "capability.granted" : "capability.revoked",
    entityTable: "profile_capability_grants",
    entityId: profileId,
    reason,
    changes: [
      { field: "capability", before: null, after: capability },
      { field: "granted", before: null, after: String(granted) },
      { field: "expiresAt", before: null, after: expiresAt ?? "no expiry" },
    ],
  });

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

  const removal = await removeCapabilityGrant(profileId, capability as Capability);
  if (!removal.ok) return { status: "error", message: "That exception no longer exists." };

  const removed = removal.value;

  await record({
    actor: actorFrom(allowed.viewer),
    action: removed!.granted ? "capability.revoked" : "capability.granted",
    entityTable: "profile_capability_grants",
    entityId: profileId,
    reason: "Exception removed; the role default applies again.",
    changes: [{ field: "capability", before: capability, after: "role default" }],
  });

  revalidatePath("/users");
  return { status: "success", message: "Exception removed. The role default applies again." };
}
