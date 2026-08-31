import { describe, expect, it } from "vitest";
import { can, capabilitiesFor, type Viewer } from "@/lib/domain/capabilities";
import type { Capability, UserRole } from "@/lib/domain/types";

const viewer = (role: UserRole, overrides: Partial<Viewer> = {}): Viewer => ({
  role,
  active: true,
  ...overrides,
});

const ALL_CAPABILITIES: Capability[] = [
  "manage_users",
  "manage_tags",
  "manage_vaccinations",
  "edit_verified_records",
  "view_exact_location",
  "view_aggregate_map",
  "export_reports",
  "view_audit_log",
];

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
    expect(can(v, "edit_verified_records")).toBe(true);
    expect(can(v, "view_exact_location")).toBe(true);
    expect(can(v, "view_aggregate_map")).toBe(true);

    expect(can(v, "manage_users")).toBe(false);
    expect(can(v, "export_reports")).toBe(false);
    expect(can(v, "view_audit_log")).toBe(false);
  });

  it("field personnel hold no capability by default", () => {
    const v = viewer("field_personnel");
    for (const capability of ALL_CAPABILITIES) {
      expect(can(v, capability), capability).toBe(false);
    }
  });

  it("field personnel never get exact location from their role alone", () => {
    // Access is earned per-owner through a recent valid scan, evaluated
    // server-side. It must never come from the role.
    expect(can(viewer("field_personnel"), "view_exact_location")).toBe(false);
  });
});

describe("explicit capability exceptions", () => {
  it("a grant adds a capability the role lacks", () => {
    const v = viewer("field_personnel", { grants: { export_reports: true } });
    expect(can(v, "export_reports")).toBe(true);
    expect(can(v, "manage_users")).toBe(false);
  });

  it("a revocation removes a capability the role has", () => {
    const v = viewer("administrator", { grants: { manage_users: false } });
    expect(can(v, "manage_users")).toBe(false);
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
