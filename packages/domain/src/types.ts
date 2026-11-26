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
  | "register_records"
  | "edit_verified_records"
  | "view_exact_location"
  | "view_aggregate_map"
  | "export_reports"
  | "view_audit_log";

export type PetSpecies = "dog" | "cat" | "other";
export type PetSex = "male" | "female" | "unknown";
export type RegistrationStatus = "draft" | "pending" | "verified" | "rejected";
/**
 * How a household's coordinates were obtained.
 *
 * `address_lookup` is RESERVED, not missing. Nothing in the application
 * produces it and nothing is expected to: geocoding an address means calling
 * an external service, and the brief permits no cloud resources. The value
 * exists because `public.location_source` declares it, and a TypeScript union
 * narrower than its database enum is a runtime error waiting for the first row
 * that uses the extra value.
 *
 * Distinguish this from a value that is PROMISED but unproducible, which is a
 * defect — `rate_limited` sat in ScanResult that way, giving several files
 * branches that looked like coverage and could never run. A reservation is
 * fine as long as it says so, which is what this comment is for.
 */
export type LocationSource = "device_gps" | "manual_pin" | "address_lookup";
export type TagStatus = "issued" | "active" | "replaced" | "revoked";

export type ScanResult =
  | "known"
  | "unknown"
  | "inactive"
  | "unauthorized"
  | "malformed"
  | "rate_limited"
  /** A stock tag: issued or active, linked to no animal yet. Names no pet. */
  | "unassigned"
  | "unresolved";

/**
 * Where a queued operation has got to.
 *
 * `processing` is RESERVED. The current sync endpoint applies an operation
 * within the request that carries it, so nothing is ever observed mid-flight.
 * The value is in `public.sync_status` and is load-bearing there — the partial
 * index over the outbox covers `status in ('pending', 'processing')` — so it
 * must stay, and it becomes reachable the moment application moves to a worker.
 *
 * Do not remove it to satisfy a "this value is never assigned" warning. The
 * database can hand it back, and a union that cannot represent it turns a
 * legitimate row into a type error at the boundary.
 */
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
  /**
   * The animal this collar belongs to, or null for STOCK — a tag written and
   * numbered at a desk before anybody decided which animal it is for. Stock
   * always carries a `label`, which is how it is linked later.
   */
  petId: string | null;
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
  /**
   * The readable label printed on the collar, e.g. `CDO-0042`, or null.
   *
   * Not on the chip, and never used to resolve a scan — see `tag-label.ts`.
   */
  label: string | null;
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
  | "tag.issued_offline"
  | "tag.verified"
  | "tag.replaced"
  | "tag.deactivated"
  | "tag.assigned"
  | "tag.label_changed"
  | "tag.restored"
  | "location.captured"
  | "location.updated"
  | "report.exported"
  | "user.role_changed"
  | "user.activated"
  | "user.deactivated"
  | "user.account_created"
  | "user.password_reset"
  | "user.password_changed"
  | "capability.granted"
  | "capability.revoked"
  | "owner.archived"
  | "owner.restored"
  | "pet.archived"
  | "pet.restored"
  | "device.registered"
  | "device.revoked";

export interface ScanEvent {
  clientOperationId?: string;
  capturedAt?: string;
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
/**
 * A browser or phone a staff member has signed in on.
 *
 * Exists so a lost, shared or handed-on device can be cut off without changing
 * anybody's password. The service worker caches every page a person visits, so
 * a field phone holds household names, contact numbers and barangays in Cache
 * Storage — and sign-out is the only thing that purges them. A device nobody
 * signed out of needs a lever somewhere else, and this is it.
 */
/**
 * A barangay outline, for drawing.
 *
 * The geometry is whatever `ST_AsGeoJSON` produced — a GeoJSON Polygon or
 * MultiPolygon object — and is deliberately typed loosely: this crosses into a
 * map library that validates it far better than a hand-written type would, and
 * a narrower type here would be a second, weaker copy of the GeoJSON spec.
 *
 * Simplified for display only. `is_within_pilot_area()` still tests points
 * against the full-precision column, because a household near a boundary must
 * not be judged by a line that was smoothed to save bytes.
 */
export interface BarangayBoundary {
  code: string;
  name: string;
  geometry: unknown;
}

export interface TrustedDevice {
  id: string;
  profileId: string;
  /** Derived from the user agent, for a human reading a list of four rows. */
  label: string;
  /** Stored verbatim as well, because a summary that guessed wrong is worse. */
  userAgent: string | null;
  registeredAt: string;
  lastSeenAt: string | null;
  /** Set once and never cleared: a revoked device is replaced, not restored. */
  revokedAt: string | null;
  revokedByName: string | null;
}

export interface CapabilityGrant {
  id: string;
  profileId: string;
  capability: Capability;
  granted: boolean;
  reason: string;
  grantedBy: string;
  grantedByName: string;
  createdAt: string;
  /**
   * The INSTANT the grant lapses, not the date it was written against.
   *
   * A date left the missing half of the value to whoever read it, and the two
   * readers invented different halves — see `grant-expiry.ts`. Convert with
   * `grantExpiryInstant` on the way in and `grantExpiryDate` on the way out;
   * ask `isGrantExpired` rather than comparing it by hand.
   */
  expiresAt: string | null;
}

/** Vaccination currency, derived rather than stored. */
export type VaccinationStanding = "current" | "due_soon" | "overdue" | "none";
