import "server-only";

import { createClient } from "@/lib/supabase/server";
import { assertComplete } from "@/lib/data/completeness";
import type { HouseholdLocation, LocationSource } from "@identipet/domain";

/**
 * Exact household coordinates, decided by the database.
 *
 * The TypeScript in `access.ts` is a mirror of the SQL; this is the SQL. Where
 * both exist the database is the authority, and in Supabase mode the mirror is
 * not consulted at all — `can_view_exact_location` and
 * `get_household_location` are asked directly.
 *
 * That matters beyond tidiness. `get_household_location` is the only path that
 * RECORDS the access, including refusals, and it is VOLATILE precisely so it
 * can. A TypeScript reimplementation reading the column would bypass both the
 * entitlement check and the record of having asked — and the column revoke
 * means it could not read it anyway.
 */

export async function canViewExactLocation(ownerId: string): Promise<boolean> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("can_view_exact_location", { p_owner_id: ownerId });

  /*
    An error is treated as "no". Failing closed is the only safe direction for
    a privacy gate: a transient fault must not widen access, and the caller
    already renders "no location on file" for a refusal, so the outcome is a
    missing address rather than a broken page.
  */
  if (error) return false;
  return data === true;
  /*
    A note on what this is worth, in this backend.

    It is ADVISORY here, and that was measured rather than assumed: making this
    return `true` unconditionally was run against the real database and changed
    nothing a test could see. It cannot, because in Supabase mode nothing
    depends on it for enforcement —

      * the READ deliberately bypasses it (see `access.ts`), because
        `get_household_location` checks entitlement itself and is the only path
        that records the access, refusals included;
      * the CAPTURE goes through `capture_household_location`, which is
        SECURITY INVOKER, so `owners_update` decides regardless of what this
        said.

    What it still buys is the sentence. Without it a field worker capturing a
    point for a household nobody scanned gets a policy violation instead of
    "only after a valid scan of one of their pets". That is worth keeping and
    is not worth mistaking for the gate: the database is the gate. In the
    fixtures backend, which has no policies, the TypeScript check in
    `access.ts` IS the gate, and that one is covered.
  */
}

export async function getHouseholdLocation(ownerId: string): Promise<HouseholdLocation | null> {
  const supabase = await createClient();

  /*
    A POST, which is what `.rpc()` issues, and it has to be.

    `get_household_location` is VOLATILE because it writes an access record.
    PostgREST runs GET /rpc/ in a read-only transaction, so invoking it that
    way fails rather than quietly skipping the logging — a distinction the
    function's own comment records, having been marked STABLE once while
    claiming to log.
  */
  const { data, error } = await supabase.rpc("get_household_location", { p_owner_id: ownerId });

  if (error || !Array.isArray(data) || data.length === 0) {
    /*
      Empty for "not entitled" and empty for "no location on file", and the
      two are indistinguishable on purpose. Telling them apart would let
      somebody without permission map which households have been surveyed,
      which is itself information they should not have.
    */
    return null;
  }

  const row = data[0] as { longitude: number; latitude: number; accuracy_m: number | null };

  /*
    The RPC returns the point and its accuracy, deliberately and nothing else.

    Source, consent and verification are ordinary owner columns that any staff
    member may read, so they are fetched from the owner row rather than
    duplicated into the entitlement-checked path. Only the coordinates need
    gating; when they were taken and whether anybody has checked them do not,
    and widening the gated function to carry them would mean a second place
    that has to be kept in step.

    This read is reached only AFTER the RPC returned a point, so it cannot
    disclose anything a refused caller did not already fail to get.
  */
  const { data: provenance } = await supabase
    .from("owners")
    .select("location_source, location_consent_at, location_verified_at")
    .eq("id", ownerId)
    .maybeSingle();

  return {
    longitude: row.longitude,
    latitude: row.latitude,
    accuracyM: row.accuracy_m,
    // A point cannot exist without either, per the CHECK constraints the
    // schema-invariant suite proves — so the fallbacks are unreachable and
    // exist only to satisfy the non-nullable shape.
    source: provenance?.location_source ?? "manual_pin",
    consentAt: provenance?.location_consent_at ?? new Date(0).toISOString(),
    verifiedAt: provenance?.location_verified_at ?? null,
  };
}

/** Whether a capture may be written, which is the same entitlement as reading. */
export async function setHouseholdLocation(
  ownerId: string,
  input: {
    longitude: number;
    latitude: number;
    // Nullable, like the column: a device that reports no accuracy is not
    // the same as one reporting zero.
    accuracyM: number | null;
    source: LocationSource;
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  const supabase = await createClient();

  /*
    One RPC, not an update composed here.

    The application cannot build the value: `household_location` is revoked
    from `authenticated`, so a client-side write would mean sending well-known
    text or hex WKB through PostgREST — two round trips, a serialisation nobody
    reviews, and the longitude/latitude order restated somewhere new.
    `capture_household_location` keeps that order in the one place that already
    documents it, and runs with INVOKER rights so `owners_update` still decides
    whether this person may amend this household.
  */
  const { error } = await supabase.rpc("capture_household_location", {
    p_owner_id: ownerId,
    p_longitude: input.longitude,
    p_latitude: input.latitude,
    p_accuracy_m: input.accuracyM,
    p_source: input.source,
  });

  if (error) return { ok: false, message: error.message };
  return { ok: true };
}

/** One point per household, keyed by owner id. Coordinates only. */
export type HouseholdPoints = Map<string, { longitude: number; latitude: number }>;

interface PointRow {
  owner_id: string;
  longitude: number;
  latitude: number;
}

function toPoints(data: unknown): HouseholdPoints {
  const points: HouseholdPoints = new Map();
  if (!Array.isArray(data)) return points;
  for (const row of data as PointRow[]) {
    points.set(row.owner_id, { longitude: row.longitude, latitude: row.latitude });
  }
  return points;
}

/**
 * Exact points inside a viewport, for the city-wide map.
 *
 * A POST, like every other coordinate read, because `households_in_bounds` is
 * VOLATILE — it records the bulk access — and PostgREST runs GET /rpc/ in a
 * read-only transaction where that write would fail rather than quietly not
 * happen.
 *
 * An empty map on error, which is the same answer the function gives somebody
 * who is not entitled. Failing closed is the only safe direction here: a
 * transient fault must render as "no pins" rather than as pins nobody checked.
 */
export async function listHouseholdPointsInBounds(bounds: {
  west: number;
  south: number;
  east: number;
  north: number;
}): Promise<HouseholdPoints> {
  const supabase = await createClient();
  const { data, error, count } = await supabase.rpc(
    "households_in_bounds",
    {
      p_west: bounds.west,
      p_south: bounds.south,
      p_east: bounds.east,
      p_north: bounds.north,
    },
    { count: "exact" },
  );

  if (error) return new Map();

  /*
    PostgREST caps a function's result set the same way it caps a table's, and
    a map missing pins is a map somebody plans vaccination rounds from. See
    `lib/data/completeness.ts`: a short list is refused rather than drawn.

    NOT folded into the `if (error)` above. That branch fails CLOSED on
    purpose — a transient fault must render as no pins rather than as pins
    nobody checked — and completeness is a different question from
    entitlement. Answering it with an empty map would turn "there are more
    households here than one response can carry" into "this area is empty",
    which is the more misleading of the two.
  */
  assertComplete("households_in_bounds", Array.isArray(data) ? data : [], count);
  return toPoints(data);
}

/** Every exact point, for the CSV export. Gated on export_reports as well. */
export async function listAllHouseholdPoints(): Promise<HouseholdPoints> {
  const supabase = await createClient();
  const { data, error, count } = await supabase.rpc(
    "household_points_for_export",
    {},
    { count: "exact" },
  );

  if (error) return new Map();

  /*
    The same cap, and here it is worse than a short map: this backs a CSV the
    office acts on. Reproduced at 1000 of 1128 against a seeded database with
    a thousand extra households on it, with nothing in the payload to say the
    file was short.
  */
  assertComplete("household_points_for_export", Array.isArray(data) ? data : [], count);
  return toPoints(data);
}
