import type { AuditAction, Capability, ScanResult } from "./types";

/**
 * Words the two apps must say identically.
 *
 * These lived inside the website's pages — twice for scan results, once on the
 * dashboard and once in the audit log, already disagreeing ("Unreadable tag"
 * against "Unreadable"). The field app would have been a third copy. Here they
 * are one, and both apps read them.
 */

export const SCAN_RESULT_LABELS: Record<ScanResult, string> = {
  known: "Resolved",
  unknown: "Unknown tag",
  unresolved: "Unresolved offline scan",
  inactive: "Inactive tag",
  unauthorized: "Not permitted",
  malformed: "Unreadable tag",
  rate_limited: "Rate limited",
  unassigned: "Unlinked stock tag",
};

/** The badge tone for each scan result, in the tone names both apps share. */
export const SCAN_RESULT_TONES = {
  known: "success",
  unknown: "warning",
  unresolved: "neutral",
  inactive: "warning",
  unauthorized: "danger",
  malformed: "danger",
  rate_limited: "danger",
  unassigned: "neutral",
} as const satisfies Record<ScanResult, "success" | "warning" | "danger" | "neutral">;

export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  "owner.created": "Owner registered",
  "owner.updated": "Owner amended",
  "pet.created": "Pet registered",
  "pet.updated": "Pet amended",
  "vaccination.created": "Vaccination recorded",
  "vaccination.corrected": "Vaccination corrected",
  "tag.issued": "Tag issued",
  "tag.issued_offline": "Tag numbered offline",
  "tag.verified": "Tag verified",
  "tag.replaced": "Tag replaced",
  "tag.deactivated": "Tag deactivated",
  "tag.assigned": "Tag linked to a pet",
  "tag.label_changed": "Tag ID changed",
  "tag.restored": "Tag restored to storage",
  "location.captured": "Location captured",
  "location.updated": "Location changed",
  "report.exported": "Report exported",
  "user.role_changed": "Role changed",
  "user.activated": "Account activated",
  "user.deactivated": "Account deactivated",
  "user.account_created": "Account created",
  "user.password_reset": "Password reset",
  "user.password_changed": "Password changed",
  "capability.granted": "Permission granted",
  "capability.revoked": "Permission revoked",
  "owner.archived": "Owner archived",
  "owner.restored": "Owner restored",
  "pet.archived": "Pet archived",
  "pet.restored": "Pet restored",
  "device.registered": "Device registered",
  "device.revoked": "Device revoked",
};

/** Corrections, revocations and exports are the entries an auditor looks for. */
export const NOTABLE_AUDIT_ACTIONS: ReadonlySet<AuditAction> = new Set<AuditAction>([
  "vaccination.corrected",
  "tag.replaced",
  "tag.deactivated",
  "location.updated",
  "report.exported",
  // Anything that changes who can do what is what an auditor looks for first.
  "user.role_changed",
  "user.deactivated",
  // Creating an account and resetting a password both hand somebody a way
  // into the register, which is precisely what an auditor came to check.
  "user.account_created",
  "user.password_reset",
  "capability.granted",
  "capability.revoked",
  "owner.archived",
  "pet.archived",
  // Cutting a device off is how a lost or shared phone stops holding the
  // register, so it is exactly what somebody reviewing an incident looks for.
  "device.revoked",
]);

/** The CSV extracts, as both apps offer them. Each export is audited. */
export const REPORT_KINDS = [
  {
    kind: "vaccinations-due",
    name: "Vaccinations due",
    description:
      "Every registered animal that is overdue or due within 30 days, with its owner and barangay. With a year or month chosen, every animal whose vaccination falls due in it.",
  },
  {
    kind: "owners",
    name: "Owner register",
    description:
      "All registered households, their barangay, registration status and pet count. Archived households are included and marked.",
  },
  {
    kind: "pets",
    name: "Pet register",
    description:
      "All registered animals with owner, derived age and whether a tag is active. Archived animals are included and marked.",
  },
] as const;

/**
 * The "Discard changes?" warning, said the same way in both apps: the phone
 * before any exit from a form holding unsaved input, the website before
 * leaving such a form by a link, a reload or closing the tab.
 */
export const UNSAVED_CHANGES_TITLE = "Discard changes?";
export const UNSAVED_CHANGES_MESSAGE = "What you have typed on this screen has not been saved.";

/** Every capability, in the order both apps' staff screens list them. */
export const ALL_CAPABILITIES: readonly Capability[] = [
  "manage_users",
  "manage_tags",
  "manage_vaccinations",
  "register_records",
  "edit_verified_records",
  "view_exact_location",
  "view_aggregate_map",
  "export_reports",
  "view_audit_log",
];
