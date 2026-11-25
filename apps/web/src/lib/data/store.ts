import { OWNERS, PETS, PROFILES, SCAN_EVENTS, TAGS, VACCINATIONS } from "./fixtures";
import { DATA_SOURCE } from "./source";
import type {
  AuditEvent,
  PerformanceAttemptRecord,
  CapabilityGrant,
  TrustedDevice,
  HouseholdLocation,
  Profile,
  NfcTag,
  Owner,
  Pet,
  ScanEvent,
  VaccinationRecord,
} from "@identipet/domain";

/**
 * TEMPORARY in-memory write store.
 *
 * The fixtures module exports frozen sample data; this wraps it in something
 * mutable so create/edit flows can be built and reviewed before Postgres is
 * available. It is deliberately crude, and deliberately honest about it:
 *
 *   * State lives in the server process. Restart the dev server and every
 *     change is gone. Nothing here is persistence.
 *   * It is attached to globalThis so Hot Module Replacement does not silently
 *     reset your edits mid-session, which is confusing while building forms.
 *   * The optimistic-concurrency check below mirrors what the database will do
 *     with the `version` column, so the conflict path is exercised now rather
 *     than discovered later.
 *
 * Deleted wholesale in Chunk 10 when the repository talks to Supabase.
 */

export type FixtureTag = NfcTag & { issuedBy?: string; numberReleasedAt?: string };

interface MutableStore {
  owners: Owner[];
  pets: Pet[];
  vaccinations: VaccinationRecord[];
  tags: FixtureTag[];
  /**
   * Tags numbered on a phone with no signal: the phone's operation id to the
   * tag it created. The database keeps this as `nfc_tags.client_operation_id`
   * (migration 048); a retried sync is answered from it.
   */
  offlineTagOperations: Map<string, string>;
  /**
   * Precise household coordinates, keyed by owner id.
   *
   * Held SEPARATELY from the owner records on purpose. In the database these
   * are a column whose SELECT privilege is revoked, reachable only through an
   * entitlement-checked function; keeping them out of the Owner object here
   * reproduces that shape, so no ordinary owner read can leak them and no
   * future `select *` quietly starts returning coordinates.
   */
  householdLocations: Map<string, HouseholdLocation>;
  scanEvents: ScanEvent[];
  /** Performance test results (`performance_attempts`). Append-only. */
  performanceAttempts: StoredPerformanceAttempt[];
  /**
   * The audit trail. Append-only — see lib/audit/record.ts, which is the only
   * module permitted to push here and exposes no update or delete.
   */
  auditEvents: AuditEvent[];
  /** Staff records. Mutable: roles and activation are administered in-app. */
  profiles: Profile[];
  /**
   * Sign-in addresses, keyed by profile id.
   *
   * Held SEPARATELY for the same reason as household locations, and it is not
   * an implementation convenience. `public.profiles` has no email column —
   * the address lives in `auth.users`, which Supabase Auth owns and this store
   * does not model. Putting it on the Profile object would invent a field the
   * real schema does not have, and the next `select *` would start returning
   * it.
   *
   * It exists at all so the duplicate-account refusal is reproduced on the
   * rule PostgreSQL actually applies. Keying that check on the display name
   * instead — which is what this backend did at first — refuses two staff who
   * happen to share a name and accepts two who share an address, which is the
   * real rule backwards in both directions.
   */
  staffEmails: Map<string, string>;
  /**
   * Per-person permission exceptions, in both directions. A revocation is
   * stored as a record rather than as an absence so "why can this person not
   * do X" stays answerable.
   */
  capabilityGrants: CapabilityGrant[];
  /**
   * Devices a staff member has signed in on.
   *
   * Empty in fixtures mode and stays that way: there is no sign-in there, so
   * nothing ever registers one. It exists so the administration screen renders
   * the same component against both backends rather than branching on which is
   * running.
   */
  trustedDevices: TrustedDevice[];
}

const GLOBAL_KEY = Symbol.for("identipet.devstore");

type GlobalWithStore = typeof globalThis & { [GLOBAL_KEY]?: MutableStore };

function createStore(): MutableStore {
  return {
    owners: OWNERS.map((o) => ({ ...o })),
    pets: PETS.map((p) => ({ ...p })),
    vaccinations: VACCINATIONS.map((v) => ({ ...v })),
    tags: TAGS.map((t) => ({ ...t })),
    offlineTagOperations: new Map(),
    scanEvents: SCAN_EVENTS.map((e) => ({ ...e })),
    performanceAttempts: [],
    auditEvents: [],
    profiles: PROFILES.map((p) => ({ ...p })),
    /*
      The four seeded accounts' addresses, matching supabase/seed.sql, so that
      creating a duplicate of a SEEDED person is refused here as it would be
      there. Seeding only the ones created at runtime would leave the most
      likely duplicate — a second Ana Reyes — accepted.
    */
    staffEmails: new Map([
      ["a0000000-0000-4000-8000-000000000001", "ana.reyes@cdo.local"],
      ["a0000000-0000-4000-8000-000000000002", "lito.santos@cdo.local"],
      ["a0000000-0000-4000-8000-000000000003", "jonas.uy@cdo.local"],
      ["a0000000-0000-4000-8000-000000000004", "lorna.vergara@cdo.local"],
    ]),
    capabilityGrants: [],
    trustedDevices: [],
    householdLocations: new Map(
      OWNERS.filter((o) => o.hasHouseholdLocation).map((o, i) => [
        o.id,
        {
          // Scattered across Cagayan de Oro City, the pilot area. These are
          // invented households placed on real ground, not real addresses.
          //
          // Longitude FIRST, and the two are far enough apart here that a
          // transposition is obvious: CDO sits near 124.6E, 8.5N, so swapping
          // them puts every household in the Philippine Sea rather than a few
          // streets away.
          longitude: 124.63 + i * 0.004,
          latitude: 8.47 + i * 0.003,
          accuracyM: 12 + i,
          source: o.locationSource ?? "manual_pin",
          consentAt: "2026-06-01T03:00:00Z",
          verifiedAt: o.locationVerifiedAt,
        },
      ]),
    ),
  };
}

export function store(): MutableStore {
  /*
    In Supabase mode, reaching this function is a BUG, and a dangerous one.

    The repository now has two backends and the screens go through it. Several
    other paths do not: the audit trail reader, every Server Action that
    writes, and the scan resolver all still call `store()` directly. Left
    unguarded, those would quietly serve fixture data from inside an
    application whose lists, counts and detail pages are showing the real
    register.

    That specific mixture is worse than either backend being broken. The audit
    page proved it: it rendered "No changes recorded yet" over a database that
    had recorded several events, which is precisely the reassurance an auditor
    must never be given falsely. A staff member cannot tell which rows on a
    screen are real, and neither can the person reviewing the pilot.

    So this fails loudly instead. Every un-wired path becomes an obvious error
    rather than a plausible lie, and the error names what has not been done
    yet. Deleting this guard is not the way to make a page work in Supabase
    mode — wiring that page to the repository is.
  */
  if (DATA_SOURCE === "supabase") {
    throw new Error(
      "The in-memory store was read while IDENTIPET_DATA_SOURCE=supabase. " +
        "This path has not been wired to the database yet, and serving fixture " +
        "data beside real records would be indistinguishable from real records. " +
        "See repository.supabase.ts for the pattern.",
    );
  }

  const g = globalThis as GlobalWithStore;
  g[GLOBAL_KEY] ??= createStore();
  return g[GLOBAL_KEY];
}

/** Test/reset helper. Not reachable from the UI. */
export function resetStore(): void {
  (globalThis as GlobalWithStore)[GLOBAL_KEY] = createStore();
}

export type WriteResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "conflict"; currentVersion: number };

/**
 * Applies an update only if the caller's base version still matches.
 *
 * This is the optimistic-concurrency rule the sync engine depends on: a stale
 * write is REJECTED and surfaced, never merged silently. Last-write-wins is
 * how a field correction quietly erases a clinician's edit.
 */
export function updateWithVersion<T extends { id: string; version: number }>(
  collection: T[],
  id: string,
  baseVersion: number,
  apply: (current: T) => T,
): WriteResult<T> {
  const index = collection.findIndex((row) => row.id === id);
  if (index === -1) return { ok: false, reason: "not_found" };

  const current = collection[index]!;
  if (current.version !== baseVersion) {
    return { ok: false, reason: "conflict", currentVersion: current.version };
  }

  const next = { ...apply(current), version: current.version + 1 };
  collection[index] = next;
  return { ok: true, value: next };
}

/**
 * Deterministic-ish id generator for locally created records.
 *
 * Uses the platform CSPRNG so ids do not collide. Real ids come from the
 * database's gen_random_uuid().
 */
export function newId(): string {
  return crypto.randomUUID();
}

/** A performance attempt as stored: the attempt, and who sent it. */
/** As stored: no person, the sender's role only (migration 047). */
export type StoredPerformanceAttempt = PerformanceAttemptRecord;
