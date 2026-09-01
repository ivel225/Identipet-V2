/**
 * Domain types mirroring the SQL schema in supabase/migrations/.
 *
 * These are hand-written for now. Once the local Supabase stack is running,
 * `supabase gen types typescript` will produce the authoritative Database type
 * and these should be re-expressed in terms of it rather than duplicated.
 */

export type UserRole = "administrator" | "veterinary_staff" | "field_personnel";

export type Capability =
  | "manage_users"
  | "manage_tags"
  | "manage_vaccinations"
  | "edit_verified_records"
  | "view_exact_location"
  | "view_aggregate_map"
  | "export_reports"
  | "view_audit_log";

export type PetSpecies = "dog" | "cat" | "other";
export type PetSex = "male" | "female" | "unknown";
export type RegistrationStatus = "draft" | "pending" | "verified" | "rejected";
export type LocationSource = "device_gps" | "manual_pin" | "address_lookup";
export type TagStatus = "issued" | "active" | "replaced" | "revoked";

export type ScanResult =
  "known" | "unknown" | "inactive" | "unauthorized" | "malformed" | "rate_limited";

export type SyncStatus = "pending" | "processing" | "applied" | "conflict" | "failed";

export interface Profile {
  id: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface Barangay {
  id: string;
  code: string;
  name: string;
}

export interface Owner {
  id: string;
  firstName: string;
  middleName: string | null;
  lastName: string;
  fullName: string;
  contactNumber: string | null;
  email: string | null;
  addressLine: string | null;
  barangayId: string | null;
  barangayName: string | null;
  /**
   * Whether a household point exists at all. This is safe to expose to any
   * staff member. The coordinates themselves are NOT part of this type —
   * they come from the `get_household_location` RPC, which re-checks
   * entitlement per call. See migration 004.
   */
  hasHouseholdLocation: boolean;
  locationSource: LocationSource | null;
  locationVerifiedAt: string | null;
  registrationStatus: RegistrationStatus;
  createdAt: string;
  updatedAt: string;
  version: number;
  archivedAt: string | null;
  /**
   * Why the record was archived. Mirrors owners.archive_reason, which the
   * database CHECK requires whenever archived_at is set — an archived record
   * with no stated reason is exactly what an audit cannot accept.
   */
  archiveReason: string | null;
}

/**
 * Precise coordinates. Only ever obtained through the entitlement-checked RPC.
 *
 * Deliberately NOT part of the Owner type: a general owner read must not be
 * able to carry these by accident. Fetching them is a separate, separately
 * authorised call, mirroring the column-level revoke in migration 004.
 */
export interface HouseholdLocation {
  longitude: number;
  latitude: number;
  accuracyM: number | null;
  source: LocationSource;
  /** When the household agreed. The database refuses a point without this. */
  consentAt: string;
  verifiedAt: string | null;
}

export interface Pet {
  id: string;
  ownerId: string;
  name: string;
  species: PetSpecies;
  breed: string | null;
  sex: PetSex;
  color: string | null;
  /** Age is derived from this, never stored. */
  birthDate: string | null;
  distinguishingMarks: string | null;
  photoPath: string | null;
  registrationStatus: RegistrationStatus;
  createdAt: string;
  updatedAt: string;
  version: number;
  archivedAt: string | null;
  /** See Owner.archiveReason. */
  archiveReason: string | null;
}

export interface NfcTag {
  id: string;
  petId: string;
  /**
   * SHA-256 hex of the tag's opaque token.
   *
   * The plaintext token exists on the physical tag and, briefly, in the
   * response to whoever issued it. It is never stored. A database leak
   * therefore does not let anyone forge a tag - they would have to invert
   * SHA-256 to recover something they could write.
   */
  tokenHash: string;
  status: TagStatus;
  issuedAt: string;
  verifiedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  replacedTagId: string | null;
}

export interface VaccinationRecord {
  id: string;
  petId: string;
  vaccineName: string;
  dateAdministered: string;
  nextDueDate: string | null;
  dose: string | null;
  manufacturer: string | null;
  batchLot: string | null;
  administeredBy: string | null;
  facility: string | null;
  notes: string | null;
  /** Set on the replacement record, pointing back at what it supersedes. */
  correctedFromId: string | null;
  correctionReason: string | null;
  archivedAt: string | null;
  /**
   * Why this record was superseded. Mirrors vaccination_records.archive_reason,
   * which the database CHECK requires whenever archived_at is set — an archived
   * clinical record with no stated reason is exactly what an audit cannot accept.
   */
  archiveReason: string | null;
}

/**
 * An entry in the immutable audit trail.
 *
 * Mirrors public.audit_events. The `before`/`after` snapshots are REDACTED
 * summaries, never whole records: an audit log that quietly accumulates every
 * owner's phone number becomes the least protected copy of the most sensitive
 * data in the system.
 */
export interface AuditEvent {
  id: string;
  occurredAt: string;
  actorId: string | null;
  actorName: string | null;
  actorRole: UserRole | null;
  /** Short verb-noun, e.g. "owner.created", "vaccination.corrected". */
  action: AuditAction;
  entityTable: string;
  entityId: string | null;
  reason: string | null;
  /** Redacted field-level summary of what changed. */
  changes: AuditChange[];
}

export interface AuditChange {
  field: string;
  /** Redacted. For sensitive fields this is a description, not the value. */
  before: string | null;
  after: string | null;
}

export type AuditAction =
  | "owner.created"
  | "owner.updated"
  | "pet.created"
  | "pet.updated"
  | "vaccination.created"
  | "vaccination.corrected"
  | "tag.issued"
  | "tag.verified"
  | "tag.replaced"
  | "tag.deactivated"
  | "location.captured"
  | "location.updated"
  | "report.exported"
  | "user.role_changed"
  | "user.activated"
  | "user.deactivated"
  | "capability.granted"
  | "capability.revoked"
  | "owner.archived"
  | "owner.restored"
  | "pet.archived"
  | "pet.restored";

export interface ScanEvent {
  id: string;
  occurredAt: string;
  petId: string | null;
  actorId: string | null;
  result: ScanResult;
  source: "online" | "offline_queued";
}

/**
 * An explicit per-person permission exception.
 *
 * Mirrors public.profile_capability_grants. Exceptions run in BOTH directions:
 * `granted: true` adds a capability the role lacks, `granted: false` removes
 * one the role has. Representing a revocation as a record rather than as an
 * absence is what makes "why can this person not do X" answerable.
 *
 * The reason is mandatory. A permission exception with no stated reason is
 * indistinguishable from a mistake six months later.
 */
export interface CapabilityGrant {
  id: string;
  profileId: string;
  capability: Capability;
  granted: boolean;
  reason: string;
  grantedBy: string;
  grantedByName: string;
  createdAt: string;
  expiresAt: string | null;
}

/** Vaccination currency, derived rather than stored. */
export type VaccinationStanding = "current" | "due_soon" | "overdue" | "none";
