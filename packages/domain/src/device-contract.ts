import { z } from "zod";
import type { RateLimitOptions } from "./rate-limit";
import type { RegistrationSummary } from "./registrations";
import type {
  AuditEvent,
  ScanResult,
  CapabilityGrant,
  Profile,
  TrustedDevice,
  Capability,
  PetSpecies,
  RegistrationStatus,
  UserRole,
  VaccinationStanding,
} from "./types";

/**
 * What a device may ask the server, beyond scanning and syncing.
 *
 * The field app cannot call Server Actions — those are a framework mechanism
 * that only a Next.js client can invoke — so anything the phone needs which
 * the browser does through an action needs an HTTP endpoint here, with the
 * same guard written out again.
 *
 * "Again" is the risk. Every path below duplicates a rule the web app already
 * enforces, and a duplicated rule is one that can drift. The mitigation is
 * that both sides call the SAME capability check and the same repository, so
 * what is duplicated is the plumbing rather than the decision.
 */

export const AUTH_TOKEN_PATH = "/api/auth/token";
export const TAGS_ISSUE_PATH = "/api/tags/issue";
export const PETS_SEARCH_PATH = "/api/pets/search";

/*
  The three the field app browses with.

  They exist because the phone now carries the console's own five
  destinations rather than a capture tool's four, and a page the browser
  renders on the server is not something a device can ask for. Each one
  mirrors exactly one web page and is deliberately no wider than it:

    * SUMMARY_PATH        -> the dashboard's counts
    * OWNERS_SEARCH_PATH  -> /owners
    * PETS_LIST_PATH      -> /pets

  Note what is NOT here. There is no households path, because the map
  endpoints already exist and already ask for bounds and two separate
  entitlements — adding a device-shaped copy of them would be a second
  door onto the coordinates, and the reason the existing one is safe is
  that it is the only one.
*/
export const SUMMARY_PATH = "/api/summary";
/** Performance test results: POST attempts here; see `performance.ts`. */
export const PERFORMANCE_PATH = "/api/performance";
export const OWNERS_SEARCH_PATH = "/api/owners/search";
export const PETS_LIST_PATH = "/api/pets/list";

/*
  And the two records behind a row.

  The lists had chevrons on every row and nothing behind them — an
  affordance promising a record that did not open. These are the pages
  /pets/[id] and /owners/[id] render in the browser, in the shape a phone
  can read.
*/
export const PET_DETAIL_PATH = "/api/pets";
export const OWNER_DETAIL_PATH = "/api/owners";

/** Blank tags the office has numbered, for the field app's Tag Storage. */
export const TAGS_STOCK_PATH = "/api/tags/stock";

/**
 * Everything put away, with what it needs to be brought back.
 *
 * The field app can archive a record, and an archived record leaves every
 * list — so without this it could put something away and never find it again.
 * The console solves that with one Archive page rather than by remembering a
 * record's address, and this is that page in the shape a phone can read.
 */
export const ARCHIVE_PATH = "/api/archive";

/** Animals with a vaccination overdue or due soon — the vaccination round's work list. */
export const VACCINATIONS_DUE_PATH = "/api/vaccinations/due";

/** Households whose name closely matches one being registered — the duplicate warning. */
export const OWNERS_SIMILAR_PATH = "/api/owners/similar";

/** Staff administration — the console's /users, for the field app. */
export const USERS_PATH = "/api/users";

/**
 * Sign-in attempts, per EMAIL rather than per address.
 *
 * The attack worth stopping is guessing one account's password. Limiting by IP
 * instead would put the whole office behind one municipal NAT address on a
 * single budget, so one person fat-fingering their password twice would lock
 * out the front desk — and an attacker on a phone network would sail past it
 * on a different address anyway.
 *
 * Ten attempts in five minutes is generous for somebody who genuinely forgot,
 * and useless for anybody working through a list.
 */
export const AUTH_RATE_LIMIT: RateLimitOptions = { limit: 10, windowMs: 5 * 60_000 };

/** Issuing tags from a device. Deliberately tighter than scanning. */
export const TAG_ISSUE_RATE_LIMIT: RateLimitOptions = { limit: 30, windowMs: 60_000 };

/** Searching the register from a device. */
export const PET_SEARCH_RATE_LIMIT: RateLimitOptions = { limit: 60, windowMs: 60_000 };

/**
 * Sign in, or exchange a refresh token.
 *
 * One endpoint with two shapes rather than two endpoints, because they return
 * the same thing and a device treats them the same way: both answers are "here
 * is a live session" or "sign in again".
 */
export const deviceAuthRequestSchema = z.union([
  z.object({
    grant: z.literal("password"),
    email: z.string().trim().min(1).max(320),
    password: z.string().min(1).max(200),
  }),
  z.object({
    grant: z.literal("refresh"),
    refreshToken: z.string().min(1).max(4096),
  }),
]);

export type DeviceAuthRequest = z.infer<typeof deviceAuthRequestSchema>;

/**
 * A live session, as a device holds it.
 *
 * Carries the display name, role and EFFECTIVE capabilities so the app can
 * show who is signed in and decide which controls to offer, without a second
 * round trip. None of it is TRUSTED for authorisation — every endpoint
 * resolves the caller from the token itself, because a device can put whatever
 * it likes in its own storage.
 *
 * `capabilities` is sent rather than derived on the device for two reasons.
 * Deriving it would put a second copy of the permission matrix in the field
 * app, which is precisely what this package exists to prevent; and the matrix
 * alone is not the answer anyway, because per-person exceptions live in the
 * database and a device cannot see them. Somebody granted `manage_tags` as an
 * exception would otherwise be refused a control the server would have allowed.
 */
export interface DeviceSession {
  accessToken: string;
  refreshToken: string;
  /** Epoch milliseconds. The device refreshes before this, not after. */
  expiresAt: number;
  profileId: string;
  displayName: string;
  role: UserRole;
  capabilities: Capability[];
}

export const petSearchQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
});

/** A pet a blank tag could be assigned to. Mirrors the web action's shape. */
export interface DeviceTaggablePet {
  id: string;
  name: string;
  createdAt?: string;
  species: string;
  ownerName: string;
  /** A pet may not hold two live tags. Reported so the list can say why. */
  hasLiveTag: boolean;
}

/**
 * What a device may narrow a browse by.
 *
 * `q` has no minimum, unlike `petSearchQuerySchema` above, and the difference
 * is intentional. That one is a SEARCH: it answers "which animal am I about to
 * tag", and a one-character query there returns most of the register to a
 * screen whose purpose is picking one row. This is a LIST, which has to render
 * with no query at all, because that is what opening the tab does.
 *
 * The device routes return 25 rows per page and accept page numbers up to 200.
 */
export const deviceBrowseQuerySchema = z.object({
  barangay: z.uuid().toLowerCase().optional(),
  q: z.string().trim().max(80).optional(),
  status: z.enum(["draft", "pending", "verified", "rejected"]).optional(),
  species: z.enum(["dog", "cat", "other"]).optional(),
  page: z.coerce.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  suggest: z.enum(["1"]).optional(),
});

/** One household, as the field app's Owners tab lists it. */
export interface DeviceOwnerSummary {
  id: string;
  name: string;
  createdAt?: string;
  version?: number;
  firstName?: string;
  middleName?: string | null;
  lastName?: string;
  barangayId?: string | null;
  barangayName?: string | null;
  /**
   * The postal line, which every signed-in staff member may read — it is on
   * the web list too.
   *
   * The COORDINATES are a different question and are not here. `Owner` in the
   * domain omits them by construction for exactly this reason: they come from
   * `get_household_location`, which re-checks entitlement per call, so no
   * amount of carelessness in a route like this can leak them.
   */
  address: string | null;
  registrationStatus: RegistrationStatus;
  /** Whether a pin exists at all, which is safe. Never where it is. */
  hasHouseholdLocation: boolean;
  /**
   * What the record still lacks — "No contact number", "No email" — from
   * `missingOwnerInfo`. Sent as the gaps rather than the fields, so a list
   * that deliberately carries no contact details can still say which are
   * absent without carrying the ones that are present.
   */
  missing: string[];
}

/** One animal, as the field app's Pets tab lists it. */
export interface DevicePetSummary {
  id: string;
  ownerId?: string;
  version?: number;
  name: string;
  createdAt?: string;
  species: PetSpecies;
  breed: string | null;
  /** Coat colour — the console's register lists breed · colour · age. */
  color: string | null;
  markings: string | null;
  /** "5 years 3 months", already formatted, so both apps say it identically. */
  age: string;
  ownerName: string;
  registrationStatus: RegistrationStatus;
  vaccination: VaccinationStanding;
  /** What the record still lacks, from `missingPetInfo`. */
  missing: string[];
}

/** A page of either, with enough to say where it sits in the whole. */
export interface DeviceBrowsePage<T> {
  rows: T[];
  total: number;
  page: number;
  pageCount: number;
}

/** The dashboard's five numbers. Counts only — no records travel with them. */
export interface DeviceRegisterCounts {
  owners: number;
  pets: number;
  activeTags: number;
  pendingVerification: number;
  scansToday: number;
  /**
   * Scans per day for the last seven days, oldest first, for the sparkline.
   *
   * Seven integers, and deliberately nothing else. The console draws the same
   * shape from the same numbers; sending the scan ROWS so the phone could
   * count them itself would put a week of resolution telemetry — every tag,
   * every outcome, every time — on a device, to draw a line 90 pixels wide.
   */
  scansThisWeek: number[];
  /**
   * The five most recent scans, as the console dashboard's "Recent scans"
   * lists them: what happened, when, and whether it was queued offline. No
   * animal and no person — the dashboard shows neither, to any role.
   */
  recentScans: DeviceScanSummary[];
  /**
   * Pets and owners registered each month of one year (`?year=`, this year by
   * default) and each year overall, archived ones in their own columns. The
   * console's "Registrations" card, from the same `summariseRegistrations`.
   * Counts only.
   */
  registrations: RegistrationSummary;
}

/** One scan, as the dashboard and the scan log list it. */
export interface DeviceScanSummary {
  id: string;
  occurredAt: string;
  result: ScanResult;
  source: "online" | "offline_queued";
}

/** The console's Scan & Audit Log, for the field app. `view_audit_log` only. */
export const AUDIT_PATH = "/api/audit";

export interface DeviceAuditLog {
  /** The most recent hundred audit entries, newest first. */
  events: AuditEvent[];
  /** The most recent fifty scans, newest first. */
  scans: DeviceScanSummary[];
}

/**
 * One vaccination, as a record page lists it.
 *
 * The whole row, not a summary of it, for two reasons. A CORRECTION replaces
 * every field at once — it archives the original and writes a new record — so a
 * form that opened on four of nine fields would blank the other five as the
 * price of fixing a date. And `archivedAt` is what tells a superseded row from
 * a current one: the history deliberately includes corrections, because a
 * clinical record with its corrections quietly removed cannot be audited, and
 * a screen that cannot see the difference shows a corrected shot as if it
 * still stood.
 */
export interface DeviceVaccination {
  id: string;
  vaccineName: string;
  dateAdministered: string;
  nextDueDate: string | null;
  dose: string | null;
  manufacturer: string | null;
  batchLot: string | null;
  administeredBy: string | null;
  facility: string | null;
  notes: string | null;
  /** Set when this row was superseded by a correction, or null. */
  archivedAt: string | null;
}

/** One collar this animal has held. */
export interface DeviceTagSummary {
  id: string;
  label: string;
  status: string;
  issuedAt: string | null;
}

/** An animal's record, as /pets/[id] shows it. */
export interface DevicePetDetail extends DevicePetSummary {
  sex: string;
  color: string | null;
  ownerId: string;
  /**
   * The stored date, not the formatted age above.
   *
   * `age` is derived for reading; an edit has to send back what is on file, and
   * a form that re-derived a date from "4 years 4 months" would rewrite the
   * record every time somebody opened it.
   */
  birthDate: string | null;
  /**
   * The row version, for editing.
   *
   * An edit sends the version it started from and the database refuses a write
   * against a newer one, so two people amending the same animal cannot
   * silently overwrite each other — the second is told to look first.
   */
  version: number;
  /**
   * When the record was archived, and why, or null for a live record.
   *
   * A direct fetch returns archived records on purpose — the alternative is a
   * row that cannot be opened to be restored. So the record has to SAY it is
   * archived, loudly, rather than looking like any other.
   */
  archivedAt: string | null;
  archiveReason: string | null;
  /**
   * The photograph's id for GET /api/photos/:id, or null. An id, not a URL:
   * the bytes need the caller's credential, which the route checks per read.
   */
  photoId: string | null;
  vaccinations: DeviceVaccination[];
  tags: DeviceTagSummary[];
}

/**
 * A household's record, as /owners/[id] shows it.
 *
 * This carries the contact number and email, which the LIST deliberately does
 * not. That is the web page's own rule and this mirrors it: the list is a
 * scannable index and the record is the thing you opened on purpose.
 *
 * Worth stating explicitly, because a SCAN withholds the same details from
 * field personnel. The two are different questions. Scanning a collar in the
 * street identifies an animal you have found, and whose owner you have not yet
 * been introduced to; opening a household in the register is the register, and
 * the browser shows it to every signed-in member of staff.
 */
export interface DeviceOwnerDetail extends DeviceOwnerSummary {
  contactNumber: string | null;
  email: string | null;
  barangayName: string | null;
  /**
   * The name in parts, and the address as stored.
   *
   * `name` and `address` above are joined for reading. An edit form needs the
   * fields the record actually holds, or saving would push a reconstructed
   * string back into three columns.
   */
  firstName: string;
  middleName: string | null;
  lastName: string;
  addressLine: string | null;
  barangayId: string | null;
  /** The row version, for editing. See `DevicePetDetail.version`. */
  version: number;
  /** See `DevicePetDetail.archivedAt`. */
  archivedAt: string | null;
  archiveReason: string | null;
  pets: DevicePetSummary[];
}

/** One archived record, as the archive lists it. */
export interface DeviceArchivedRecord {
  id: string;
  title: string;
  /** The household for an animal, the address for a household. */
  meta: string | null;
  archivedAt: string | null;
  archiveReason: string | null;
}

/**
 * The archive's three sections.
 *
 * Each is empty for somebody who may not restore what is in it, exactly as
 * each section of the console's page is hidden from them: records need
 * `edit_verified_records`, removed tags need `manage_tags`. The flags say
 * which, so the screen can explain an empty section rather than implying
 * nothing was ever archived.
 */
export interface DeviceArchive {
  owners: DeviceArchivedRecord[];
  pets: DeviceArchivedRecord[];
  tags: DeviceTagSummary[];
  mayRestoreRecords: boolean;
  mayRestoreTags: boolean;
}

/**
 * A household that may be the one being registered again.
 *
 * Name, address and barangay only — what the Owners register already shows —
 * so the warning can say "this might be Maria Santos of Carmen" without
 * becoming a way to read contact details by guessing names.
 */
export interface DeviceSimilarOwner {
  id: string;
  name: string;
  address: string | null;
  barangayName: string | null;
  /** Same canonical name, not merely close. */
  exact: boolean;
}

/**
 * Everything the staff administration screen shows: every account, every
 * per-person permission exception, every registered device. `manage_users`
 * only — the same three reads the console's /users page makes.
 */
export interface DeviceUserAdmin {
  profiles: Profile[];
  grants: CapabilityGrant[];
  devices: TrustedDevice[];
}

/** What a staff administration action may ask for. */
export type DeviceUserAction =
  "role" | "active" | "grant" | "clear" | "revoke_device" | "create" | "reset";

/** One animal on the due list. */
export interface DeviceDueRow {
  petId: string;
  petName: string;
  species: string;
  ownerId: string;
  ownerName: string;
  barangayId: string | null;
  barangayName: string | null;
  /** The worst of its due vaccines. */
  standing: "overdue" | "due_soon";
  /** The soonest due date among them. */
  nextDueDate: string;
  vaccines: { vaccineName: string; nextDueDate: string; standing: "overdue" | "due_soon" }[];
}

/**
 * The due list, with its two totals.
 *
 * Shown to every signed-in member of staff: it names animals, households and
 * barangays, which the Pets and Owners registers already show them, and field
 * personnel are the ones who walk the vaccination rounds it is for.
 */
export interface DeviceDueList {
  rows: DeviceDueRow[];
  overdue: number;
  dueSoon: number;
}

export const tagIssueRequestSchema = z.object({
  petId: z.uuid(),
});

/**
 * The response to issuing a tag from a device.
 *
 * `payload` is the plaintext to write, returned exactly once and never stored.
 * It is the only place in the system where a secret crosses the wire in a
 * response, which is why the route that produces it is capability-gated,
 * rate-limited and audited.
 */
export interface DeviceTagIssued {
  tagId: string;
  payload: string;
  petName: string;
}
