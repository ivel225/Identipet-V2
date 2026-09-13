import { z } from "zod";
import type { RateLimitOptions } from "./rate-limit";
import type {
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
  q: z.string().trim().min(2).max(80),
});

/** A pet a blank tag could be assigned to. Mirrors the web action's shape. */
export interface DeviceTaggablePet {
  id: string;
  name: string;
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
 * The page ceiling is what keeps that from being a bulk export. Fifty rows at
 * a time, two hundred pages, is ten thousand records — more than the pilot
 * holds, and far slower to walk than it is worth to anybody who has already
 * signed in and could read the same rows in a browser.
 */
export const deviceBrowseQuerySchema = z.object({
  q: z.string().trim().max(80).optional(),
  status: z.enum(["draft", "pending", "verified", "rejected"]).optional(),
  species: z.enum(["dog", "cat", "other"]).optional(),
  page: z.coerce.number().int().min(1).max(200).optional(),
});

/** One household, as the field app's Owners tab lists it. */
export interface DeviceOwnerSummary {
  id: string;
  name: string;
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
}

/** One animal, as the field app's Pets tab lists it. */
export interface DevicePetSummary {
  id: string;
  name: string;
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
}

/** One vaccination, as a record page lists it. */
export interface DeviceVaccination {
  id: string;
  vaccineName: string;
  dateAdministered: string;
  nextDueDate: string | null;
  administeredBy: string | null;
  facility: string | null;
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
  pets: DevicePetSummary[];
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
