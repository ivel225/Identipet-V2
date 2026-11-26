import type { Capability, UserRole } from "./types";

/**
 * Client-side mirror of `public.role_default_capabilities` (migration 001).
 *
 * ⚠ THIS IS FOR RENDERING ONLY.
 *
 * Deciding what to show a user is not the same as deciding what they may do.
 * Every one of these capabilities is independently enforced by Row Level
 * Security in the database, so a user who defeats this map — by editing
 * client state, replaying a request, or calling the API directly — still gets
 * refused. If you ever find yourself relying on this map as the only barrier
 * in front of an operation, that operation is unprotected.
 */
const ROLE_DEFAULTS: Record<UserRole, readonly Capability[]> = {
  administrator: [
    "manage_users",
    "manage_tags",
    "manage_vaccinations",
    "register_records",
    "edit_verified_records",
    "view_exact_location",
    "view_aggregate_map",
    "export_reports",
    "view_audit_log",
  ],
  veterinary_staff: [
    "manage_tags",
    "manage_vaccinations",
    "register_records",
    "edit_verified_records",
    "view_exact_location",
    "view_aggregate_map",
  ],
  field_personnel: ["view_exact_location"],
};

export const REGISTRATION_FORBIDDEN_MESSAGE =
  "You do not have permission to register owners or pets.";
export const LOCATION_WRITE_FORBIDDEN_MESSAGE =
  "You do not have permission to change household locations.";

export interface Viewer {
  readonly role: UserRole;
  /** Per-person exceptions from `profile_capability_grants`. */
  readonly grants?: Readonly<Partial<Record<Capability, boolean>>>;
  readonly active: boolean;
}

export function capabilitiesFor(viewer: Viewer): readonly Capability[] {
  if (!viewer.active) return [];

  const defaults = new Set<Capability>(ROLE_DEFAULTS[viewer.role]);

  for (const [capability, granted] of Object.entries(viewer.grants ?? {})) {
    if (granted) defaults.add(capability as Capability);
    else defaults.delete(capability as Capability);
  }

  return [...defaults];
}

export function can(viewer: Viewer, capability: Capability): boolean {
  if (!viewer.active) return false;

  const override = viewer.grants?.[capability];
  if (override !== undefined) return override;

  return ROLE_DEFAULTS[viewer.role].includes(capability);
}

export const ROLE_LABELS: Record<UserRole, string> = {
  administrator: "Administrator",
  veterinary_staff: "Veterinary Staff",
  field_personnel: "Field Personnel",
};
