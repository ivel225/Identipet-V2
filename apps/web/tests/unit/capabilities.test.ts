import { describe, expect, it } from "vitest";
import {
  ALL_CAPABILITIES,
  can,
  capabilitiesFor,
  capabilityGrantSchema,
  type Viewer,
} from "@identipet/domain";
import type { UserRole } from "@identipet/domain";

const viewer = (role: UserRole, overrides: Partial<Viewer> = {}): Viewer => ({
  role,
  active: true,
  ...overrides,
});

/**
 * The permission matrix from the pilot's agreed roles.
 *
 * This mirrors `role_default_capabilities` in migration 001. When the database
 * is live, the DB/RLS suite asserts the same matrix server-side — this test
 * only guards the rendering mirror from drifting out of step with it.
 */
describe("role permission matrix", () => {
  it("administrator holds every capability", () => {
    for (const capability of ALL_CAPABILITIES) {
      expect(can(viewer("administrator"), capability), capability).toBe(true);
    }
  });

  it("veterinary staff manage clinical work and tags but not users", () => {
    const v = viewer("veterinary_staff");
    expect(can(v, "manage_tags")).toBe(true);
    expect(can(v, "manage_vaccinations")).toBe(true);
    expect(can(v, "register_records")).toBe(true);
    expect(can(v, "edit_verified_records")).toBe(true);
    expect(can(v, "view_exact_location")).toBe(true);
    expect(can(v, "view_aggregate_map")).toBe(true);

    expect(can(v, "manage_users")).toBe(false);
    expect(can(v, "export_reports")).toBe(false);
    expect(can(v, "view_audit_log")).toBe(false);
  });

  it("field personnel hold only the exact-location read capability by default", () => {
    const v = viewer("field_personnel");
    expect(capabilitiesFor(v)).toEqual(["view_exact_location"]);
    for (const capability of ALL_CAPABILITIES) {
      expect(can(v, capability), capability).toBe(capability === "view_exact_location");
    }
  });

  it("validates registration permission overrides for user management", () => {
    expect(
      capabilityGrantSchema.safeParse({
        profileId: "f6300000-0000-4000-8000-000000000001",
        capability: "register_records",
        granted: true,
        reason: "Approved registration exception",
        expiresAt: null,
      }).success,
    ).toBe(true);
  });
});

describe("explicit capability exceptions", () => {
  it("a grant adds a capability the role lacks", () => {
    const v = viewer("field_personnel", { grants: { register_records: true } });
    expect(can(v, "register_records")).toBe(true);
    expect(can(v, "manage_users")).toBe(false);
  });

  it("a revocation removes a capability the role has", () => {
    const v = viewer("administrator", { grants: { register_records: false } });
    expect(can(v, "register_records")).toBe(false);
    expect(can(v, "view_audit_log")).toBe(true);
  });

  it("is reflected in the full capability list", () => {
    const v = viewer("veterinary_staff", {
      grants: { export_reports: true, manage_tags: false },
    });
    const caps = capabilitiesFor(v);
    expect(caps).toContain("export_reports");
    expect(caps).not.toContain("manage_tags");
  });
});

describe("deactivated accounts", () => {
  it("hold nothing, whatever their role", () => {
    for (const role of ["administrator", "veterinary_staff", "field_personnel"] as const) {
      const v = viewer(role, { active: false });
      expect(capabilitiesFor(v)).toEqual([]);
      for (const capability of ALL_CAPABILITIES) {
        expect(can(v, capability), `${role}/${capability}`).toBe(false);
      }
    }
  });

  it("cannot be re-enabled by an explicit grant", () => {
    const v = viewer("field_personnel", { active: false, grants: { manage_users: true } });
    expect(can(v, "manage_users")).toBe(false);
  });
});
