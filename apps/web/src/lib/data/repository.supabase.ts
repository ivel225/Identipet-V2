import "server-only";

import {
  canonicalName,
  DUPLICATE_NAME_THRESHOLD,
  pilotDayStartInstant,
  sortByBarangayName,
} from "@identipet/domain";
import { createClient } from "@/lib/supabase/server";
import { assertComplete } from "./completeness";
import { fetchEveryPage, MAX_PAGES } from "./paging";
import { resolvePage, toPage } from "./page-request";
import type {
  Barangay,
  BarangayBoundary,
  Capability,
  CapabilityGrant,
  NfcTag,
  Owner,
  Pet,
  Profile,
  ScanEvent,
  PerformanceAttemptRecord,
  RegistrationCountRow,
  TrustedDevice,
  VaccinationRecord,
} from "@identipet/domain";
import type {
  DashboardCounts,
  DuplicateOwnerMatch,
  OwnerFilters,
  Page,
  PageRequest,
  PetFilters,
} from "./repository.types";
import type { PerformanceQuery } from "./repository";

/**
 * Read-side data access, backed by PostgreSQL through Supabase.
 *
 * The second implementation of the contract in `repository.types.ts`. Every
 * query here goes through the request's authenticated client, so it arrives as
 * the `authenticated` role with the user's JWT and every policy in migration
 * 004 applies. A read this file is not entitled to make comes back empty or
 * refused, exactly as the policy matrix proves.
 *
 * ## What is NOT selected, ever
 *
 * `household_location` and `location_accuracy_m` are not in any column list
 * below, and could not be: migration 004 revokes them from `authenticated`, so
 * naming one turns the whole query into a 42501. `has_household_location` — a
 * generated column carrying only the fact that a point exists — is what the
 * Owner type actually needs. The coordinates come from
 * `get_household_location`, which re-checks entitlement per call and records
 * the access.
 *
 * ## Why the column lists are explicit
 *
 * `select("*")` would be shorter and would break the moment somebody reads
 * this file expecting it to be safe: it names the protected columns implicitly
 * and is refused. Listing columns states what this application is entitled to
 * see, and fails at the query rather than at the policy when that changes.
 */

/** Fail loudly rather than returning an empty list that reads as "no records". */
function orThrow<T>(
  what: string,
  result: { data: T | null; error: { message: string } | null },
): T {
  if (result.error) {
    /*
      A policy refusal and a broken query look identical to a caller that
      swallows errors — both produce nothing. Silently returning [] here would
      render "No pets registered yet" over a database full of pets, which is
      the most misleading possible outcome.
    */
    throw new Error(`${what}: ${result.error.message}`);
  }
  if (result.data === null) throw new Error(`${what}: no data and no error`);
  return result.data;
}

/**
 * The same, for a query that must return the WHOLE set or nothing.
 *
 * The rule itself is in `completeness.ts`, which is a plain module so it can be
 * unit-tested — this file is `server-only` and nothing in it can be reached
 * from Vitest. Read that file for why a truncated list is refused rather than
 * rendered, and for the reproduction.
 *
 * The last line of defence now that `fetchEveryPage` exists. Anything that
 * still asks for a whole table in one request has to be right about the table
 * being small — `listProfiles` and `listBarangays` are — and this is what says
 * so out loud on the day one of them stops being. Neither should be WALKED:
 * both fill a dropdown, and a dropdown that pages is a dropdown nobody can
 * use, so refusing is the answer that leads somewhere.
 */
function orThrowComplete<T>(
  what: string,
  result: { data: T[] | null; error: { message: string } | null; count: number | null },
): T[] {
  const rows = orThrow(what, result);
  assertComplete(what, rows, result.count);
  return rows;
}

// Complete exports allow up to 250,000 rows per source. Fail if it cannot fit.
const COMPLETE_REGISTER_MAX_PAGES = 250;

// ---------------------------------------------------------------------------
// Row shapes and mapping
// ---------------------------------------------------------------------------

const OWNER_COLUMNS = [
  "id",
  "first_name",
  "middle_name",
  "last_name",
  "full_name",
  "contact_number",
  "email",
  "address_line",
  "barangay_id",
  "has_household_location",
  "location_source",
  "location_verified_at",
  "registration_status",
  "created_at",
  "updated_at",
  "version",
  "archived_at",
  "archive_reason",
].join(", ");

interface OwnerRow {
  id: string;
  first_name: string;
  middle_name: string | null;
  last_name: string;
  full_name: string;
  contact_number: string | null;
  email: string | null;
  address_line: string | null;
  barangay_id: string | null;
  has_household_location: boolean;
  location_source: Owner["locationSource"];
  location_verified_at: string | null;
  registration_status: Owner["registrationStatus"];
  created_at: string;
  updated_at: string;
  version: number;
  archived_at: string | null;
  archive_reason: string | null;
  barangays?: { name: string } | null;
}

function toOwner(row: OwnerRow): Owner {
  return {
    id: row.id,
    firstName: row.first_name,
    middleName: row.middle_name,
    lastName: row.last_name,
    fullName: row.full_name,
    contactNumber: row.contact_number,
    email: row.email,
    addressLine: row.address_line,
    barangayId: row.barangay_id,
    barangayName: row.barangays?.name ?? null,
    hasHouseholdLocation: row.has_household_location,
    locationSource: row.location_source,
    locationVerifiedAt: row.location_verified_at,
    registrationStatus: row.registration_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason,
  };
}

const PET_COLUMNS = [
  "id",
  "owner_id",
  "name",
  "species",
  "breed",
  "sex",
  "color",
  "birth_date",
  "distinguishing_marks",
  "photo_path",
  "registration_status",
  "created_at",
  "updated_at",
  "version",
  "archived_at",
  "archive_reason",
].join(", ");

interface PetRow {
  id: string;
  owner_id: string;
  name: string;
  species: Pet["species"];
  breed: string | null;
  sex: Pet["sex"];
  color: string | null;
  birth_date: string | null;
  distinguishing_marks: string | null;
  photo_path: string | null;
  registration_status: Pet["registrationStatus"];
  created_at: string;
  updated_at: string;
  version: number;
  archived_at: string | null;
  archive_reason: string | null;
}

function toPet(row: PetRow): Pet {
  return {
    id: row.id,
    ownerId: row.owner_id,
    name: row.name,
    species: row.species,
    breed: row.breed,
    sex: row.sex,
    color: row.color,
    birthDate: row.birth_date,
    distinguishingMarks: row.distinguishing_marks,
    photoPath: row.photo_path,
    registrationStatus: row.registration_status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason,
  };
}

// ---------------------------------------------------------------------------
// Reference data
// ---------------------------------------------------------------------------

export async function listBarangays(): Promise<Barangay[]> {
  const supabase = await createClient();
  /*
    Guarded rather than walked, because this one should never need walking.

    Cagayan de Oro has eighty-odd barangays and this pilot seeds four. If a
    national list were ever imported — the Philippines has some forty thousand —
    the cap would cut it silently, and a barangay missing from a dropdown is a
    household that gets filed under the wrong one. Refusing says so; walking
    would quietly make a select element with forty thousand options in it.
  */
  const rows = orThrowComplete(
    "listBarangays",
    await supabase
      .from("barangays")
      .select("id, code, name, active", { count: "exact" })
      .eq("active", true)
      // Ordered here too, so a caller that ignores the sort below still gets
      // something stable rather than the planner's whim.
      .order("name"),
  );

  /*
    Re-ordered naturally. PostgREST can order by a column and not by an
    expression, and "Barangay 1, Barangay 10, Barangay 11 … Barangay 2" is not
    how anybody looks for a barangay in a list of eighty. See
    `barangay-order.ts` for why this is presentation rather than schema.
  */
  return sortByBarangayName(
    rows.map((r) => ({ id: r.id, code: r.code, name: r.name, active: r.active })),
  );
}

/**
 * Active barangay outlines, for the map to draw under the pins.
 *
 * Empty until real geometry is imported, which is the honest rendering of "no
 * boundary data" — see `supabase/import-barangay-boundaries.mjs` for why the
 * polygons are not invented here.
 *
 * Not walked in pages: eighty simplified outlines is one response, and the
 * completeness guard is what would say so if a city with more than a thousand
 * barangays ever loaded this.
 */
export async function listBarangayBoundaries(): Promise<BarangayBoundary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("barangay_boundaries");

  if (error) throw new Error(`listBarangayBoundaries: ${error.message}`);

  const rows = (data ?? []) as { code: string; name: string; geometry: unknown }[];
  return rows.map((r) => ({ code: r.code, name: r.name, geometry: r.geometry }));
}

export async function listProfiles(): Promise<Profile[]> {
  const supabase = await createClient();
  // The staff of one city veterinary office. If this ever needs paging,
  // something has gone wrong that a longer list will not fix.
  const rows = orThrowComplete(
    "listProfiles",
    await supabase
      .from("profiles")
      .select("id, display_name, role, active, created_at", { count: "exact" })
      .order("display_name"),
  );
  return rows.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    role: r.role,
    active: r.active,
    createdAt: r.created_at,
  }));
}

export async function listProfilesPage(request: PageRequest = {}): Promise<Page<Profile>> {
  const supabase = await createClient();
  const counted = await supabase.from("profiles").select("id", { count: "exact", head: true });
  if (counted.error) throw new Error(`listProfilesPage: ${counted.error.message}`);

  const total = counted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return toPage([], 0, resolved);

  const rows = orThrow(
    "listProfilesPage",
    await supabase
      .from("profiles")
      .select("id, display_name, role, active, created_at")
      .order("display_name")
      .order("id")
      .range(resolved.from, resolved.to),
  );

  return toPage(
    rows.map((r) => ({
      id: r.id,
      displayName: r.display_name,
      role: r.role,
      active: r.active,
      createdAt: r.created_at,
    })),
    total,
    resolved,
  );
}

// ---------------------------------------------------------------------------
// Owners
// ---------------------------------------------------------------------------

/**
 * A substring search term, as an `ilike` pattern that means what it says.
 *
 * `%` and `_` are LIKE wildcards and `\` is LIKE's escape character. Wrapping a
 * raw term in `%…%` therefore hands the user's own text to the pattern matcher
 * as syntax, and the two backends stop agreeing: the fixture store searches
 * with `includes()`, so `%` there matches a per cent sign, while here it
 * matched anything at all.
 *
 * That was neither theoretical nor small. Typing a single per cent sign into
 * the search box returned EVERY household in the register — 54 of 54 against
 * the seeded database — where the fixture backend returns none. `_` is the
 * quieter half: it matches exactly one character, so `a_b` found "Carmela B."
 * and produced a plausible wrong answer rather than an obvious one. The
 * comment in `listOwners` says the two backends have to agree about what a
 * search RETURNS and gives that as the reason for not reaching for full-text
 * search; this is what makes the claim true rather than aspirational.
 *
 * The backslash is escaped FIRST, or the backslashes added in front of `%` and
 * `_` would themselves be doubled and the pattern would go looking for a
 * literal backslash. PostgREST passes the pattern through to PostgreSQL
 * unchanged, so LIKE's default escape character is the one that applies —
 * checked against the running database rather than assumed.
 *
 * Commas are stripped rather than escaped, and that is a different problem: a
 * comma separates the terms of PostgREST's `or=(…)`, so it is filter SYNTAX
 * rather than pattern syntax. Nobody searches for one, and a broken filter is
 * worse than a slightly narrowed one.
 */
function likePattern(search: string): string {
  const term = search
    .replace(/[,]/g, " ")
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_");
  return `%${term}%`;
}

/**
 * Every household the filters match, in name order.
 *
 * Walks the result in pages: PostgREST caps a response at a thousand rows, and
 * this used to stop there without saying so. `listOwnersPage` is what a SCREEN
 * should call — this one is for the paths that genuinely need the whole set,
 * which is the CSV exports and the map's join.
 */
export async function listOwners(
  filters: OwnerFilters = {},
  requireStableCount = false,
): Promise<Owner[]> {
  const supabase = await createClient();

  const rows = (await fetchEveryPage(
    "listOwners",
    (from, to) => {
      let query = supabase
        .from("owners")
        .select(`${OWNER_COLUMNS}, barangays ( name )`, { count: "exact" })
        .is("archived_at", null);
      /*
        Ordered, and it is the paging that makes this load-bearing rather than
        cosmetic. Without a stable order the server may return a row on two
        pages and another on none, so a walked result would silently both
        duplicate and lose households. `id` breaks ties, because two people
        can share a full name.
      */
      if (!requireStableCount) query = query.order("full_name");
      query = query.order("id");

      if (filters.barangayId) query = query.eq("barangay_id", filters.barangayId);
      if (filters.status) query = query.eq("registration_status", filters.status);

      const search = filters.search?.trim();
      if (search) {
        /*
        Matches the fixture behaviour — a case-insensitive substring across the
        same fields — rather than reaching for full-text search. The two
        backends have to agree about what a search RETURNS, and `to_tsquery`
        would tokenise "0917" and "Corrales Ave" differently from `includes()`.

        The term is escaped by `likePattern`, which is where the reasons about
        wildcards and commas live — stated once so the two cannot drift.
      */
        const like = likePattern(search);
        query = query.or(
          [
            `full_name.ilike.${like}`,
            `contact_number.ilike.${like}`,
            `address_line.ilike.${like}`,
          ].join(","),
        );
      }

      return query.range(from, to);
    },
    requireStableCount,
    requireStableCount ? COMPLETE_REGISTER_MAX_PAGES : MAX_PAGES,
  )) as unknown as OwnerRow[];

  return rows.map(toOwner);
}

/**
 * One page of households, and how many there are in total.
 *
 * What a SCREEN calls. `listOwners` reads the whole register by walking pages
 * and exists for the CSV exports and the map's join; putting that behind a
 * list somebody scrolls would mean rendering every household in the city to
 * show the first fifty of them.
 *
 * Two requests rather than one, deliberately: the count is asked with
 * `head: true` so no rows cross the wire for it, and the page is asked with
 * the row window. Combining them would work — PostgREST returns both — but the
 * page number has to be clamped against the total BEFORE the window is
 * chosen, or a stale bookmark pointing past the end fetches nothing and the
 * screen shows an empty register rather than the last page.
 */
export async function listOwnersPage(
  filters: OwnerFilters = {},
  request: PageRequest = {},
): Promise<Page<Owner>> {
  const supabase = await createClient();

  const build = (columns: string, head: boolean) => {
    let query = supabase
      .from("owners")
      .select(columns, { count: "exact", head })
      .is("archived_at", null);

    if (filters.barangayId) query = query.eq("barangay_id", filters.barangayId);
    if (filters.status) query = query.eq("registration_status", filters.status);

    const search = filters.search?.trim();
    if (search) {
      const like = likePattern(search);
      query = query.or(
        [
          `full_name.ilike.${like}`,
          `contact_number.ilike.${like}`,
          `address_line.ilike.${like}`,
        ].join(","),
      );
    }
    return query;
  };

  const counted = await build("id", true);
  if (counted.error) throw new Error(`listOwnersPage: ${counted.error.message}`);
  const total = counted.count ?? 0;

  const resolved = resolvePage(request, total);
  if (total === 0) return toPage<Owner>([], 0, resolved);

  let pageQuery = build(`${OWNER_COLUMNS}, barangays ( name )`, false);
  if (request.order === "recent") {
    pageQuery = pageQuery.order("created_at", { ascending: false }).order("id");
  } else {
    // Same tie-break as the walked read: two people can share a full name, and
    // an unstable order makes page two overlap page one.
    pageQuery = pageQuery.order("full_name").order("id");
  }
  const { data, error } = await pageQuery.range(resolved.from, resolved.to);

  if (error) throw new Error(`listOwnersPage: ${error.message}`);
  const rows = (data ?? []) as unknown as OwnerRow[];

  return toPage(rows.map(toOwner), total, resolved);
}

/** One owner, INCLUDING archived. See the fixture implementation for why. */
export async function getOwner(id: string): Promise<Owner | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("owners")
    .select(`${OWNER_COLUMNS}, barangays ( name )`)
    .eq("id", id)
    .maybeSingle();

  if (error) throw new Error(`getOwner: ${error.message}`);
  return data ? toOwner(data as unknown as OwnerRow) : null;
}

export async function listArchivedOwners(): Promise<Owner[]> {
  const supabase = await createClient();
  const rows = (await fetchEveryPage(
    "listArchivedOwners",
    (from, to) =>
      supabase
        .from("owners")
        .select(`${OWNER_COLUMNS}, barangays ( name )`, { count: "exact" })
        .not("archived_at", "is", null)
        .order("archived_at", { ascending: false })
        .order("id")
        .range(from, to),
    true,
    COMPLETE_REGISTER_MAX_PAGES,
  )) as OwnerRow[];
  return rows.map(toOwner);
}

export async function listArchivedOwnersPage(request: PageRequest = {}): Promise<Page<Owner>> {
  const supabase = await createClient();
  const counted = await supabase
    .from("owners")
    .select("id", { count: "exact", head: true })
    .not("archived_at", "is", null);
  if (counted.error) throw new Error(`listArchivedOwnersPage: ${counted.error.message}`);

  const total = counted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return toPage([], 0, resolved);

  const { data, error } = await supabase
    .from("owners")
    .select(`${OWNER_COLUMNS}, barangays ( name )`)
    .not("archived_at", "is", null)
    .order("archived_at", { ascending: false })
    .order("id")
    .range(resolved.from, resolved.to);

  if (error) throw new Error(`listArchivedOwnersPage: ${error.message}`);
  return toPage(((data ?? []) as unknown as OwnerRow[]).map(toOwner), total, resolved);
}

/**
 * Households whose first-and-last name closely matches a candidate.
 *
 * Ranked by PostgreSQL now, against the trigram index migration 018 builds for
 * exactly this. It used to fetch the whole register and sort it here, which
 * `repository.supabase.ts` called "a deliberate first step, not the end state"
 * and would not move because "doing it in SQL means the two backends could rank
 * differently, and the parity test exists precisely to catch that."
 *
 * That objection is now discharged rather than ignored.
 * `pnpm check:trigram-parity` proves the two scoring implementations agree
 * across 2,485 name pairs, and `pnpm check:duplicate-parity` proves the whole
 * RULE agrees — normalisation, threshold, exact match and ordering — between
 * this and `rankByNameSimilarity`. Running the first of those found the mirror
 * genuinely wrong for every name containing `ñ`, which is why this move was not
 * safe before and is now.
 *
 * The threshold travels from the domain package rather than living in the SQL,
 * so `DUPLICATE_NAME_THRESHOLD` stays the one place it is decided.
 *
 * Two round trips, not one: the function returns ids and scores, and the rows
 * are read through the ordinary column list. That list is what keeps
 * `household_location` out of every query in this file, and a second column
 * list inside a migration is a second thing to keep in step.
 */
export async function findPossibleDuplicateOwners(
  firstName: string,
  lastName: string,
  excludeId?: string,
): Promise<DuplicateOwnerMatch[]> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("find_similar_owners", {
    p_name: canonicalName(firstName, lastName),
    p_exclude: excludeId ?? null,
    p_threshold: DUPLICATE_NAME_THRESHOLD,
  });

  if (error) throw new Error(`findPossibleDuplicateOwners: ${error.message}`);

  const ranked = (data ?? []) as { owner_id: string; score: number; exact: boolean }[];
  if (ranked.length === 0) return [];

  const { data: rows, error: readError } = await supabase
    .from("owners")
    .select(`${OWNER_COLUMNS}, barangays ( name )`)
    .in(
      "id",
      ranked.map((r) => r.owner_id),
    );

  if (readError) throw new Error(`findPossibleDuplicateOwners: ${readError.message}`);

  const byId = new Map((rows as unknown as OwnerRow[]).map((row) => [row.id, toOwner(row)]));

  /*
    Ordered by the RANKING, not by the second query.

    `in()` returns rows in whatever order the planner produces, and a duplicate
    warning that lists a 0.5 match above a 1.0 one is worse than no ordering at
    all — the exact match is the whole point of the screen. A household the
    second read cannot see is dropped rather than rendered blank: the policy
    refused it, and inventing a placeholder would disclose that it exists.
  */
  return ranked
    .map((r) => {
      const owner = byId.get(r.owner_id);
      return owner ? { owner, score: r.score, exact: r.exact } : null;
    })
    .filter((m): m is DuplicateOwnerMatch => m !== null);
}

// ---------------------------------------------------------------------------
// Pets
// ---------------------------------------------------------------------------

export async function listPets(
  filters: PetFilters = {},
  requireStableCount = false,
): Promise<Pet[]> {
  const supabase = await createClient();
  const ownerJoin = filters.barangayId ? ", owners!inner(id)" : "";

  const rows = (await fetchEveryPage(
    "listPets",
    (from, to) => {
      let query = supabase
        .from("pets")
        .select(PET_COLUMNS + ownerJoin, { count: "exact" })
        .is("archived_at", null);
      // Ordered for the paging, not for the display. See `listOwners`.
      if (!requireStableCount) query = query.order("name");
      query = query.order("id");

      if (filters.barangayId) {
        query = query.eq("owners.barangay_id", filters.barangayId).is("owners.archived_at", null);
      }
      if (filters.ownerId) query = query.eq("owner_id", filters.ownerId);
      if (filters.species) query = query.eq("species", filters.species);
      if (filters.status) query = query.eq("registration_status", filters.status);

      const search = filters.search?.trim();
      if (search) {
        const like = likePattern(search);
        query = query.or(
          [
            `name.ilike.${like}`,
            `breed.ilike.${like}`,
            `color.ilike.${like}`,
            `distinguishing_marks.ilike.${like}`,
          ].join(","),
        );
      }

      return query.range(from, to);
    },
    requireStableCount,
    requireStableCount ? COMPLETE_REGISTER_MAX_PAGES : MAX_PAGES,
  )) as unknown as PetRow[];

  return rows.map(toPet);
}

/** One page of animals, and how many there are in total. See `listOwnersPage`. */
export async function listPetsPage(
  filters: PetFilters = {},
  request: PageRequest = {},
): Promise<Page<Pet>> {
  const supabase = await createClient();
  const ownerJoin = filters.barangayId ? ", owners!inner(id)" : "";

  const build = (columns: string, head: boolean) => {
    let query = supabase
      .from("pets")
      .select(columns + ownerJoin, { count: "exact", head })
      .is("archived_at", null);

    if (filters.barangayId) {
      query = query.eq("owners.barangay_id", filters.barangayId).is("owners.archived_at", null);
    }
    if (filters.ownerId) query = query.eq("owner_id", filters.ownerId);
    if (filters.species) query = query.eq("species", filters.species);
    if (filters.status) query = query.eq("registration_status", filters.status);

    const search = filters.search?.trim();
    if (search) {
      const like = likePattern(search);
      query = query.or(
        [
          `name.ilike.${like}`,
          `breed.ilike.${like}`,
          `color.ilike.${like}`,
          `distinguishing_marks.ilike.${like}`,
        ].join(","),
      );
    }
    return query;
  };

  const counted = await build("id", true);
  if (counted.error) throw new Error(`listPetsPage: ${counted.error.message}`);
  const total = counted.count ?? 0;

  const resolved = resolvePage(request, total);
  if (total === 0) return toPage<Pet>([], 0, resolved);

  let pageQuery = build(PET_COLUMNS, false);
  if (request.order === "recent") {
    pageQuery = pageQuery.order("created_at", { ascending: false }).order("id");
  } else {
    pageQuery = pageQuery.order("name").order("id");
  }
  const { data, error } = await pageQuery.range(resolved.from, resolved.to);

  if (error) throw new Error(`listPetsPage: ${error.message}`);
  const rows = (data ?? []) as unknown as PetRow[];

  return toPage(rows.map(toPet), total, resolved);
}

/** One pet, INCLUDING archived. */
export async function getPet(id: string): Promise<Pet | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("pets")
    .select(PET_COLUMNS)
    .eq("id", id)
    .maybeSingle();

  if (error) throw new Error(`getPet: ${error.message}`);
  return data ? toPet(data as unknown as PetRow) : null;
}

export async function listArchivedPets(): Promise<Pet[]> {
  const supabase = await createClient();
  const rows = (await fetchEveryPage(
    "listArchivedPets",
    (from, to) =>
      supabase
        .from("pets")
        .select(PET_COLUMNS, { count: "exact" })
        .not("archived_at", "is", null)
        .order("archived_at", { ascending: false })
        .order("id")
        .range(from, to),
    true,
    COMPLETE_REGISTER_MAX_PAGES,
  )) as PetRow[];
  return rows.map(toPet);
}

export async function listArchivedPetsPage(request: PageRequest = {}): Promise<Page<Pet>> {
  const supabase = await createClient();
  const counted = await supabase
    .from("pets")
    .select("id", { count: "exact", head: true })
    .not("archived_at", "is", null);
  if (counted.error) throw new Error(`listArchivedPetsPage: ${counted.error.message}`);

  const total = counted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return toPage([], 0, resolved);

  const { data, error } = await supabase
    .from("pets")
    .select(PET_COLUMNS)
    .not("archived_at", "is", null)
    .order("archived_at", { ascending: false })
    .order("id")
    .range(resolved.from, resolved.to);

  if (error) throw new Error(`listArchivedPetsPage: ${error.message}`);
  return toPage(((data ?? []) as unknown as PetRow[]).map(toPet), total, resolved);
}

export async function listPetsForOwner(ownerId: string): Promise<Pet[]> {
  return listPets({ ownerId });
}

// ---------------------------------------------------------------------------
// Tags, vaccinations, scans
// ---------------------------------------------------------------------------

/**
 * `token_hash` IS selected, because `NfcTag` requires it.
 *
 * It was left out of the first version of this list on the instinct that a
 * page has no business holding it. The instinct is right and the type
 * disagrees, so the honest options were to select it or to change the shared
 * shape — and quietly returning an object missing a required field is not one
 * of them.
 *
 * Selecting it is acceptable rather than ideal. The value is a SHA-256 digest,
 * and the domain type says why that is not a credential: recovering something
 * writable to a tag would mean inverting the hash. What it is NOT is
 * necessary — no screen renders it, and it rides in the RSC payload for
 * nothing.
 *
 * Trimming it belongs with a display-type refactor that splits "the tag row"
 * from "what a page needs to show about a tag", which touches the fixtures,
 * the tag actions and their tests. Doing half of that here would leave the two
 * backends disagreeing about the shape, which is the one thing this split is
 * meant to prevent.
 */
const TAG_COLUMNS =
  "id, pet_id, token_hash, status, issued_at, verified_at, revoked_at, revoked_reason, replaced_tag_id, label";

/**
 * The tag row, stated rather than inferred.
 *
 * `listTagsForPet` lets supabase-js infer this from the select string, which
 * works because that string is a plain constant. `listActiveTags` walks pages
 * through a helper that hands back `unknown[]`, so the shape has to be written
 * down — and writing it down is the better half of the trade anyway, for the
 * same reason the owner and pet rows are declared.
 */
interface TagRow {
  id: string;
  pet_id: string;
  token_hash: string;
  status: NfcTag["status"];
  issued_at: string;
  verified_at: string | null;
  revoked_at: string | null;
  revoked_reason: string | null;
  replaced_tag_id: string | null;
  label: string | null;
}

export async function listTagsForPet(petId: string): Promise<NfcTag[]> {
  const supabase = await createClient();
  const rows = orThrow(
    "listTagsForPet",
    await supabase
      .from("nfc_tags")
      .select(TAG_COLUMNS)
      .eq("pet_id", petId)
      .order("issued_at", { ascending: false }),
  );

  return rows.map((r) => ({
    id: r.id,
    petId: r.pet_id,
    tokenHash: r.token_hash,
    status: r.status,
    issuedAt: r.issued_at,
    verifiedAt: r.verified_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacedTagId: r.replaced_tag_id,
    label: r.label,
  }));
}

export async function getActiveTagForPet(petId: string): Promise<NfcTag | null> {
  const tags = await listTagsForPet(petId);
  return tags.find((t) => t.status === "active" || t.status === "issued") ?? null;
}

const VACCINATION_COLUMNS =
  "id, pet_id, vaccine_name, date_administered, next_due_date, dose, manufacturer, " +
  "batch_lot, administered_by, facility, notes, corrected_from_id, correction_reason, " +
  "archived_at, archive_reason";

interface VaccinationRow {
  id: string;
  pet_id: string;
  vaccine_name: string;
  date_administered: string;
  next_due_date: string | null;
  dose: string | null;
  manufacturer: string | null;
  batch_lot: string | null;
  administered_by: string | null;
  facility: string | null;
  notes: string | null;
  corrected_from_id: string | null;
  correction_reason: string | null;
  archived_at: string | null;
  archive_reason: string | null;
}

function toVaccination(row: VaccinationRow): VaccinationRecord {
  return {
    id: row.id,
    petId: row.pet_id,
    vaccineName: row.vaccine_name,
    dateAdministered: row.date_administered,
    nextDueDate: row.next_due_date,
    dose: row.dose,
    manufacturer: row.manufacturer,
    batchLot: row.batch_lot,
    administeredBy: row.administered_by,
    facility: row.facility,
    notes: row.notes,
    correctedFromId: row.corrected_from_id,
    correctionReason: row.correction_reason,
    archivedAt: row.archived_at,
    archiveReason: row.archive_reason,
  };
}

export async function listVaccinationsForPet(petId: string): Promise<VaccinationRecord[]> {
  const supabase = await createClient();
  const rows = orThrow(
    "listVaccinationsForPet",
    await supabase
      .from("vaccination_records")
      .select(VACCINATION_COLUMNS)
      .eq("pet_id", petId)
      .is("archived_at", null)
      .order("date_administered", { ascending: false }),
  );
  return (rows as unknown as VaccinationRow[]).map(toVaccination);
}

/** Every row for a pet, INCLUDING archived — the history view needs both. */
export async function listVaccinationHistoryForPet(petId: string): Promise<VaccinationRecord[]> {
  const supabase = await createClient();
  const rows = orThrow(
    "listVaccinationHistoryForPet",
    await supabase
      .from("vaccination_records")
      .select(VACCINATION_COLUMNS)
      .eq("pet_id", petId)
      .order("date_administered", { ascending: false }),
  );
  return (rows as unknown as VaccinationRow[]).map(toVaccination);
}

export async function listRecentScans(limit = 25): Promise<ScanEvent[]> {
  const supabase = await createClient();
  const rows = orThrow(
    "listRecentScans",
    await supabase
      .from("scan_events")
      .select("id, occurred_at, pet_id, actor_id, result, source")
      .order("occurred_at", { ascending: false })
      .limit(limit),
  );

  return rows.map((r) => ({
    id: String(r.id),
    occurredAt: r.occurred_at,
    petId: r.pet_id,
    actorId: r.actor_id,
    result: r.result,
    source: r.source,
  }));
}

export async function listRecentScansPage(request: PageRequest = {}): Promise<Page<ScanEvent>> {
  const supabase = await createClient();
  const counted = await supabase.from("scan_events").select("id", { count: "exact", head: true });
  if (counted.error) throw new Error(`listRecentScansPage: ${counted.error.message}`);

  const total = counted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return toPage([], 0, resolved);

  const rows = orThrow(
    "listRecentScansPage",
    await supabase
      .from("scan_events")
      .select("id, occurred_at, pet_id, actor_id, result, source")
      .order("occurred_at", { ascending: false })
      .order("id", { ascending: false })
      .range(resolved.from, resolved.to),
  );

  return toPage(
    rows.map((r) => ({
      id: String(r.id),
      occurredAt: r.occurred_at,
      petId: r.pet_id,
      actorId: r.actor_id,
      result: r.result,
      source: r.source,
    })),
    total,
    resolved,
  );
}

// ---------------------------------------------------------------------------
// Dashboard aggregates
// ---------------------------------------------------------------------------

/**
 * Registrations per month, grouped by the database (`registration_counts`,
 * migration 045). Grouped there because PostgREST caps a response at a
 * thousand rows: fetching every record's date would stop counting at 1,000.
 */
export async function listRegistrationCounts(): Promise<RegistrationCountRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("registration_counts");
  if (error) throw new Error(`listRegistrationCounts: ${error.message}`);
  return (
    (data ?? []) as {
      kind: string;
      month: string;
      archived: boolean;
      registered: number | string;
    }[]
  )
    .filter((row) => row.kind === "pet" || row.kind === "owner")
    .map((row) => ({
      kind: row.kind as RegistrationCountRow["kind"],
      month: row.month,
      archived: Boolean(row.archived),
      // bigint arrives as a number or a string depending on size.
      registered: Number(row.registered),
    }));
}

export async function getDashboardCounts(): Promise<DashboardCounts> {
  const supabase = await createClient();

  /*
    Counted by the database with `head: true`, so no rows cross the wire — the
    dashboard needs five numbers, not five lists. The fixture backend filters
    arrays because that is all it can do; doing the same here would fetch the
    entire register on every dashboard render.
  */
  /*
    The pilot city's day, not the server's.

    This was `new Date(); setHours(0, 0, 0, 0)` — midnight wherever the process
    happens to think it is. On a UTC container that is eight in the morning in
    Cagayan de Oro, so "scans today" started at eight and missed the early
    round; before eight it reached back past the whole of yesterday's working
    day and counted that. It also made the figure depend on the host's `TZ`.
  */
  const startOfToday = pilotDayStartInstant();

  const [owners, pets, activeTags, pendingOwners, pendingPets, scansToday] = await Promise.all([
    supabase.from("owners").select("id", { count: "exact", head: true }).is("archived_at", null),
    supabase.from("pets").select("id", { count: "exact", head: true }).is("archived_at", null),
    supabase.from("nfc_tags").select("id", { count: "exact", head: true }).eq("status", "active"),
    supabase
      .from("owners")
      .select("id", { count: "exact", head: true })
      .is("archived_at", null)
      .eq("registration_status", "pending"),
    supabase
      .from("pets")
      .select("id", { count: "exact", head: true })
      .is("archived_at", null)
      .eq("registration_status", "pending"),
    supabase
      .from("scan_events")
      .select("id", { count: "exact", head: true })
      .gte("occurred_at", startOfToday),
  ]);

  for (const [what, result] of [
    ["owners", owners],
    ["pets", pets],
    ["activeTags", activeTags],
    ["pendingOwners", pendingOwners],
    ["pendingPets", pendingPets],
    ["scansToday", scansToday],
  ] as const) {
    if (result.error) throw new Error(`getDashboardCounts(${what}): ${result.error.message}`);
  }

  return {
    owners: owners.count ?? 0,
    pets: pets.count ?? 0,
    activeTags: activeTags.count ?? 0,
    // Counts households AND animals awaiting review, matching the fixture
    // backend — and the reason the dashboard figure links nowhere.
    pendingVerification: (pendingOwners.count ?? 0) + (pendingPets.count ?? 0),
    scansToday: scansToday.count ?? 0,
  };
}

/** One vaccination row, INCLUDING archived — a correction needs the original. */
export async function getVaccination(id: string): Promise<VaccinationRecord | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("vaccination_records")
    .select(VACCINATION_COLUMNS)
    .eq("id", id)
    .maybeSingle();

  if (error) throw new Error(`getVaccination: ${error.message}`);
  return data ? toVaccination(data as unknown as VaccinationRow) : null;
}

/** One tag by id, whatever its status. Verification compares against it. */
export async function getTag(id: string): Promise<NfcTag | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("nfc_tags")
    .select(TAG_COLUMNS)
    .eq("id", id)
    .maybeSingle();

  if (error) throw new Error(`getTag: ${error.message}`);
  if (!data) return null;

  const r = data as unknown as {
    id: string;
    pet_id: string;
    token_hash: string;
    status: NfcTag["status"];
    issued_at: string;
    verified_at: string | null;
    revoked_at: string | null;
    revoked_reason: string | null;
    replaced_tag_id: string | null;
    label: string | null;
  };

  return {
    id: r.id,
    petId: r.pet_id,
    tokenHash: r.token_hash,
    status: r.status,
    issuedAt: r.issued_at,
    verifiedAt: r.verified_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacedTagId: r.replaced_tag_id,
    label: r.label,
  };
}

/** One staff record by id. */
export async function getProfile(id: string): Promise<Profile | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("id, display_name, role, active, created_at")
    .eq("id", id)
    .maybeSingle();

  if (error) throw new Error(`getProfile: ${error.message}`);
  if (!data) return null;

  return {
    id: data.id,
    displayName: data.display_name,
    role: data.role,
    active: data.active,
    createdAt: data.created_at,
  };
}

/**
 * The tag carrying a printed ID, if any — for looking a tag up by the ID on the
 * plastic. Labels are unique (migration 035). Reads the digest and reuses the
 * digest lookup so the row is mapped in exactly one place.
 */
export async function findTagByLabel(label: string): Promise<NfcTag | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("nfc_tags")
    .select("token_hash")
    .eq("label", label)
    .maybeSingle();

  if (error) throw new Error(`findTagByLabel: ${error.message}`);
  if (!data) return null;
  return findTagByTokenHash((data as { token_hash: string }).token_hash);
}

/**
 * The tag whose stored digest matches, if any.
 *
 * Lookup is BY DIGEST, never by token. `token_hash` is UNIQUE and indexed, so
 * this is a single index probe rather than a scan — which matters on the one
 * path the brief puts a two-second budget on.
 */
export async function findTagByTokenHash(tokenHash: string): Promise<NfcTag | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("nfc_tags")
    .select(TAG_COLUMNS)
    .eq("token_hash", tokenHash)
    .maybeSingle();

  if (error) throw new Error(`findTagByTokenHash: ${error.message}`);
  if (!data) return null;

  const r = data as unknown as {
    id: string;
    pet_id: string;
    token_hash: string;
    status: NfcTag["status"];
    issued_at: string;
    verified_at: string | null;
    revoked_at: string | null;
    revoked_reason: string | null;
    replaced_tag_id: string | null;
    label: string | null;
  };

  return {
    id: r.id,
    petId: r.pet_id,
    tokenHash: r.token_hash,
    status: r.status,
    issuedAt: r.issued_at,
    verifiedAt: r.verified_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacedTagId: r.replaced_tag_id,
    label: r.label,
  };
}

/**
 * Every per-person permission exception, in both directions.
 *
 * `capability_grants_read` restricts this to somebody holding `manage_users`,
 * which is the same bar the page itself checks. Two reads rather than one
 * embedded join: the granter's name comes from `listProfiles`, so the query
 * does not depend on a foreign-key constraint name that a later migration
 * could rename out from under it.
 */
export async function listCapabilityGrants(): Promise<CapabilityGrant[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profile_capability_grants")
    .select("id, profile_id, capability, granted, reason, granted_by, created_at, expires_at")
    .order("created_at", { ascending: false });

  if (error) throw new Error(`listCapabilityGrants: ${error.message}`);
  if (!data) return [];

  const names = new Map((await listProfiles()).map((p) => [p.id, p.displayName]));

  return data.map((r) => ({
    id: r.id,
    profileId: r.profile_id,
    capability: r.capability as Capability,
    granted: r.granted,
    reason: r.reason,
    grantedBy: r.granted_by,
    // An exception whose granter has since been removed still has to render.
    // A blank name is a worse answer than saying the record is incomplete.
    grantedByName: names.get(r.granted_by) ?? "Unknown",
    createdAt: r.created_at,
    expiresAt: r.expires_at,
  }));
}

/**
 * Every device that has carried a session, revoked ones included.
 *
 * Revoked rows are kept and shown: the answer to "was that lost phone ever cut
 * off, and by whom" is the reason the columns exist, and a list that hid them
 * would make a revocation look like a device that was never registered.
 *
 * `trusted_devices_own` decides the scope — a staff member sees their own, and
 * an administrator holding `manage_users` sees everybody's — so this one query
 * serves both the account screen and the administration screen without either
 * of them filtering.
 */
export async function listTrustedDevices(): Promise<TrustedDevice[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("trusted_devices")
    .select(
      "id, profile_id, label, user_agent, registered_at, last_seen_at, revoked_at, revoked_by",
    )
    /*
      Registration order, newest first — and NOT live-devices-first, which is
      what this did at first and had to be changed.

      Sorting by status moves a row the moment it is revoked. React reconciles
      the list by device id, so the row unmounts from the top and remounts at
      the bottom, which discards the `useActionState` holding the confirmation
      the administrator just earned: the revocation succeeds and the screen
      says nothing at all about it. Keeping the order stable means the row stays
      where it was and simply changes from "in use" to "revoked", which is also
      the clearer thing to watch happen.
    */
    .order("registered_at", { ascending: false });

  if (error) throw new Error(`listTrustedDevices: ${error.message}`);
  if (!data) return [];

  const names = new Map((await listProfiles()).map((p) => [p.id, p.displayName]));

  return data.map((r) => ({
    id: r.id,
    profileId: r.profile_id,
    label: r.label,
    userAgent: r.user_agent,
    registeredAt: r.registered_at,
    lastSeenAt: r.last_seen_at,
    revokedAt: r.revoked_at,
    // A revoker who has since been removed from the register still has to
    // render as something. "Unknown" beats a blank where a name belongs.
    revokedByName: r.revoked_by ? (names.get(r.revoked_by) ?? "Unknown") : null,
  }));
}

/**
 * Every active tag.
 *
 * Exists so an export can answer "does this animal have a tag?" for a few
 * hundred animals in one query instead of calling `getActiveTagForPet` once
 * per row. `token_hash` comes back with it, as it does everywhere — it is a
 * digest, and the report never emits it.
 */
export async function listActiveTags(): Promise<NfcTag[]> {
  const supabase = await createClient();
  const rows = (await fetchEveryPage(
    "listActiveTags",
    (from, to) =>
      supabase
        .from("nfc_tags")
        .select(TAG_COLUMNS, { count: "exact" })
        .eq("status", "active")
        // One live tag per animal, so `id` alone is a stable order.
        .order("id")
        .range(from, to),
    true,
    COMPLETE_REGISTER_MAX_PAGES,
  )) as unknown as TagRow[];

  return rows.map((r) => ({
    id: r.id,
    petId: r.pet_id,
    tokenHash: r.token_hash,
    status: r.status,
    issuedAt: r.issued_at,
    verifiedAt: r.verified_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacedTagId: r.replaced_tag_id,
    label: r.label,
  }));
}

/**
 * Tags whose printed ID contains `search`, for the whole-register search.
 *
 * The same set the search page used to build by reading every active tag and
 * every stock tag and filtering them here — live tags plus tags in storage —
 * but asked of the database, so a search reads at most `limit` rows however
 * large the register grows. Search runs on every pause in typing; reading the
 * whole tag table each time was the cost worth removing.
 *
 * "In storage" is `pet_id is null`; "live" is `active`. Issued tags written for
 * an animal but not yet confirmed are neither, as before.
 */
export async function searchTagsByLabel(
  search: string,
  limit: number,
  offset = 0,
): Promise<{ rows: NfcTag[]; total: number }> {
  const supabase = await createClient();
  const { data, error, count } = await supabase
    .from("nfc_tags")
    .select(TAG_COLUMNS, { count: "exact" })
    .ilike("label", likePattern(search))
    .in("status", ["issued", "active"])
    .or("status.eq.active,pet_id.is.null")
    .order("label")
    .range(offset, offset + limit - 1);
  if (error) throw new Error(`searchTagsByLabel: ${error.message}`);

  const rows = (data ?? []) as unknown as TagRow[];
  return {
    total: count ?? rows.length,
    rows: rows.map((r) => ({
      id: r.id,
      petId: r.pet_id,
      tokenHash: r.token_hash,
      status: r.status,
      issuedAt: r.issued_at,
      verifiedAt: r.verified_at,
      revokedAt: r.revoked_at,
      revokedReason: r.revoked_reason,
      replacedTagId: r.replaced_tag_id,
      label: r.label,
    })),
  };
}

/**
 * Stock: tags with an ID and no animal yet, issued or confirmed, by ID.
 *
 * Not paged. This is a drawer of tags waiting for collars, not the register;
 * if it ever runs to a thousand, the office has a different problem.
 */
export async function listUnassignedTags(): Promise<NfcTag[]> {
  const supabase = await createClient();
  const rows = orThrow(
    "listUnassignedTags",
    await supabase
      .from("nfc_tags")
      .select(TAG_COLUMNS)
      .is("pet_id", null)
      .in("status", ["issued", "active"])
      .order("label"),
  );

  return rows.map((r) => ({
    id: r.id,
    petId: r.pet_id,
    tokenHash: r.token_hash,
    status: r.status,
    issuedAt: r.issued_at,
    verifiedAt: r.verified_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacedTagId: r.replaced_tag_id,
    label: r.label,
  }));
}

export async function listUnassignedTagsPage(
  request: PageRequest = {},
): Promise<Page<NfcTag> & { readyCount: number }> {
  const supabase = await createClient();
  const [counted, readyCounted] = await Promise.all([
    supabase
      .from("nfc_tags")
      .select("id", { count: "exact", head: true })
      .is("pet_id", null)
      .in("status", ["issued", "active"]),
    supabase
      .from("nfc_tags")
      .select("id", { count: "exact", head: true })
      .is("pet_id", null)
      .eq("status", "active"),
  ]);
  if (counted.error) throw new Error(`listUnassignedTagsPage: ${counted.error.message}`);
  if (readyCounted.error) throw new Error(`listUnassignedTagsPage: ${readyCounted.error.message}`);

  const total = counted.count ?? 0;
  const readyCount = readyCounted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return { ...toPage([], 0, resolved), readyCount };

  const rows = orThrow(
    "listUnassignedTagsPage",
    await supabase
      .from("nfc_tags")
      .select(TAG_COLUMNS)
      .is("pet_id", null)
      .in("status", ["issued", "active"])
      .order("label")
      .order("id")
      .range(resolved.from, resolved.to),
  );

  return {
    ...toPage(
      rows.map((r) => ({
        id: r.id,
        petId: r.pet_id,
        tokenHash: r.token_hash,
        status: r.status,
        issuedAt: r.issued_at,
        verifiedAt: r.verified_at,
        revokedAt: r.revoked_at,
        revokedReason: r.revoked_reason,
        replacedTagId: r.replaced_tag_id,
        label: r.label,
      })),
      total,
      resolved,
    ),
    readyCount,
  };
}

export async function listRemovedStockTags(): Promise<NfcTag[]> {
  const supabase = await createClient();
  const rows = orThrow(
    "listRemovedStockTags",
    await supabase
      .from("nfc_tags")
      .select(TAG_COLUMNS)
      .is("pet_id", null)
      .eq("status", "revoked")
      .is("number_released_at", null)
      .order("revoked_at", { ascending: false }),
  );

  return rows.map((r) => ({
    id: r.id,
    petId: r.pet_id,
    tokenHash: r.token_hash,
    status: r.status,
    issuedAt: r.issued_at,
    verifiedAt: r.verified_at,
    revokedAt: r.revoked_at,
    revokedReason: r.revoked_reason,
    replacedTagId: r.replaced_tag_id,
    label: r.label,
  }));
}

export async function listRemovedStockTagsPage(request: PageRequest = {}): Promise<Page<NfcTag>> {
  const supabase = await createClient();
  const counted = await supabase
    .from("nfc_tags")
    .select("id", { count: "exact", head: true })
    .is("pet_id", null)
    .eq("status", "revoked")
    .is("number_released_at", null);
  if (counted.error) throw new Error(`listRemovedStockTagsPage: ${counted.error.message}`);

  const total = counted.count ?? 0;
  const resolved = resolvePage(request, total);
  if (total === 0) return toPage([], 0, resolved);

  const rows = orThrow(
    "listRemovedStockTagsPage",
    await supabase
      .from("nfc_tags")
      .select(TAG_COLUMNS)
      .is("pet_id", null)
      .eq("status", "revoked")
      .is("number_released_at", null)
      .order("revoked_at", { ascending: false })
      .order("id")
      .range(resolved.from, resolved.to),
  );

  return toPage(
    rows.map((r) => ({
      id: r.id,
      petId: r.pet_id,
      tokenHash: r.token_hash,
      status: r.status,
      issuedAt: r.issued_at,
      verifiedAt: r.verified_at,
      revokedAt: r.revoked_at,
      revokedReason: r.revoked_reason,
      replacedTagId: r.replaced_tag_id,
      label: r.label,
    })),
    total,
    resolved,
  );
}

/**
 * The live pet whose photograph this is, if any.
 *
 * Archived animals are excluded here rather than in the caller, because the
 * caller's only remaining question is whether to serve the bytes and "the
 * animal is archived" must produce the same 404 as "no such photo". Answers
 * that can be told apart let somebody with a list of ids learn which are real,
 * which is what the unguessable ids exist to prevent.
 */
export async function getPetByPhotoPath(photoPath: string): Promise<Pet | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("pets")
    .select(PET_COLUMNS)
    .eq("photo_path", photoPath)
    .is("archived_at", null)
    .maybeSingle();

  if (error) throw new Error(`getPetByPhotoPath: ${error.message}`);
  return data ? toPet(data as unknown as PetRow) : null;
}

interface PerformanceRow {
  attempt_id: string;
  test_id: string | null;
  app_version: string | null;
  interrupted: boolean;
  recorder_role: PerformanceAttemptRecord["recorderRole"];
  platform: PerformanceAttemptRecord["platform"];
  operation: PerformanceAttemptRecord["operation"];
  status: PerformanceAttemptRecord["status"];
  error_code: string | null;
  occurred_at: string;
  response_start: string | null;
  response_end: string | null;
  response_ms: number | string | null;
  lookup_start: string | null;
  lookup_end: string | null;
  lookup_ms: number | string | null;
  record_start: string | null;
  record_end: string | null;
  record_ms: number | string | null;
  nfc_wait_ms: number | string | null;
  batch_size: number | null;
  lookup_server_ms: number | string | null;
  lookup_db_ms: number | string | null;
  record_server_ms: number | string | null;
  record_db_ms: number | string | null;
  write_start: string | null;
  write_end: string | null;
  write_ms: number | string | null;
  write_server_ms: number | string | null;
  write_db_ms: number | string | null;
}

const PERFORMANCE_COLUMNS =
  "attempt_id, test_id, app_version, interrupted, recorder_role, platform, operation, status, error_code, occurred_at, response_start, response_end, response_ms, lookup_start, lookup_end, lookup_ms, record_start, record_end, record_ms, nfc_wait_ms, batch_size, lookup_server_ms, lookup_db_ms, record_server_ms, record_db_ms, write_start, write_end, write_ms, write_server_ms, write_db_ms";

/**
 * Readable only with `export_reports` (the select policy, migration 046).
 * Paged through `fetchEveryPage`, because thirty days of scans passes the
 * thousand-row cap.
 */
export async function listPerformanceAttempts(
  filters: PerformanceQuery = {},
): Promise<PerformanceAttemptRecord[]> {
  const supabase = await createClient();
  const rows = (await fetchEveryPage("listPerformanceAttempts", (from, to) => {
    let query = supabase
      .from("performance_attempts")
      .select(PERFORMANCE_COLUMNS, { count: "exact" })
      .order("occurred_at", { ascending: true })
      .order("attempt_id", { ascending: true })
      .range(from, to);
    if (filters.since) query = query.gte("occurred_at", filters.since);
    if (filters.platform) query = query.eq("platform", filters.platform);
    if (filters.operation) query = query.eq("operation", filters.operation);
    if (filters.label) query = query.eq("test_id", filters.label);
    return query;
  })) as unknown as PerformanceRow[];
  // numeric arrives as a string; a millisecond count is safe as a number.
  const num = (value: number | string | null) => (value === null ? null : Number(value));
  return rows.map((row) => ({
    attemptId: row.attempt_id,
    testId: row.test_id,
    platform: row.platform,
    operation: row.operation,
    status: row.status,
    errorCode: row.error_code,
    occurredAt: row.occurred_at,
    response: { start: row.response_start, end: row.response_end, ms: num(row.response_ms) },
    lookup: {
      start: row.lookup_start,
      end: row.lookup_end,
      ms: num(row.lookup_ms),
      serverMs: num(row.lookup_server_ms),
      dbMs: num(row.lookup_db_ms),
    },
    record: {
      start: row.record_start,
      end: row.record_end,
      ms: num(row.record_ms),
      serverMs: num(row.record_server_ms),
      dbMs: num(row.record_db_ms),
    },
    write: {
      start: row.write_start,
      end: row.write_end,
      ms: num(row.write_ms),
      serverMs: num(row.write_server_ms),
      dbMs: num(row.write_db_ms),
    },
    nfcWaitMs: num(row.nfc_wait_ms),
    batchSize: row.batch_size,
    appVersion: row.app_version,
    interrupted: Boolean(row.interrupted),
    recorderRole: row.recorder_role ?? null,
  }));
}
