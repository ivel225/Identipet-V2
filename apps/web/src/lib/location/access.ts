import "server-only";
import { store } from "@/lib/data/store";
import { DATA_SOURCE } from "@/lib/data/source";
import * as sql from "./access.supabase";
import { can } from "@identipet/domain";
import type { HouseholdLocation, UserRole } from "@identipet/domain";

/**
 * Access control for exact household coordinates.
 *
 * This is the TypeScript mirror of `can_view_exact_location` and
 * `get_household_location` in migration 004. When Supabase is attached the SQL
 * becomes the authority and this file calls the RPC instead — but the rule
 * must be the same on both sides, so it is written once here in the same
 * shape.
 *
 * The rule:
 *   * Administrators and veterinary staff hold `view_exact_location` outright.
 *   * Field Personnel do NOT. They earn it per household, and only for a
 *     while, by successfully scanning one of that household's pets. An
 *     operational justification, time-boxed — not a standing privilege.
 *
 * Why time-boxed matters: a field officer needs the address of the household
 * whose dog is in front of them right now. They do not need a browsable
 * directory of where every registered household in the city lives, and the
 * difference between those two things is the entire privacy design.
 */

/** How long a scan keeps justifying access. Mirrors location_scan_window(). */
export const LOCATION_SCAN_WINDOW_MS = 60 * 60 * 1000;

export interface LocationViewer {
  id: string;
  role: UserRole;
  active: boolean;
}

export async function canViewExactLocation(
  ownerId: string,
  viewer: LocationViewer | null,
): Promise<boolean> {
  if (!viewer || !viewer.active) return false;

  /*
    In Supabase mode the database decides, and this mirror is not consulted.

    Both implementations of a rule can only be a liability if one of them is
    the authority and the other is still asked. The SQL sees the scan history
    the caller cannot, and it is the version the policy matrix proves.
  */
  if (DATA_SOURCE === "supabase") return sql.canViewExactLocation(ownerId);

  if (can({ role: viewer.role, active: viewer.active }, "view_exact_location")) return true;

  const cutoff = Date.now() - LOCATION_SCAN_WINDOW_MS;
  const ownersPets = new Set(
    store()
      .pets.filter((p) => p.ownerId === ownerId)
      .map((p) => p.id),
  );

  return store().scanEvents.some(
    (event) =>
      event.actorId === viewer.id &&
      event.result === "known" &&
      event.petId !== null &&
      ownersPets.has(event.petId) &&
      new Date(event.occurredAt).getTime() > cutoff,
  );
}

/**
 * The only sanctioned read path for precise coordinates.
 *
 * Returns null both when the caller is not entitled AND when no location is on
 * file. That symmetry is deliberate: distinguishable answers would let someone
 * without permission map which households have been surveyed, which is itself
 * information they should not have.
 */
export async function getHouseholdLocation(
  ownerId: string,
  viewer: LocationViewer | null,
): Promise<HouseholdLocation | null> {
  /*
    The Supabase path does NOT pre-check entitlement here.

    `get_household_location` checks it itself, and it is the only path that
    records the access — including refusals, which are the signal worth having.
    Short-circuiting on a TypeScript check would skip that record for exactly
    the attempts most worth knowing about.
  */
  if (DATA_SOURCE === "supabase") return sql.getHouseholdLocation(ownerId);

  if (!(await canViewExactLocation(ownerId, viewer))) return null;
  return store().householdLocations.get(ownerId) ?? null;
}

/** Records a household point through whichever backend is active. */
export async function setHouseholdLocation(
  ownerId: string,
  input: {
    longitude: number;
    latitude: number;
    // Nullable, like the column: a device that reports no accuracy is not
    // the same as one reporting zero.
    accuracyM: number | null;
    source: HouseholdLocation["source"];
  },
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (DATA_SOURCE === "supabase") {
    if (input.source === null) {
      // The CHECK constraint refuses a point with no source, so this is caught
      // either way — but caught here it has a sentence attached.
      return { ok: false, message: "A location must record how it was captured." };
    }
    return sql.setHouseholdLocation(ownerId, { ...input, source: input.source });
  }

  const now = new Date().toISOString();

  store().householdLocations.set(ownerId, {
    longitude: input.longitude,
    latitude: input.latitude,
    accuracyM: input.accuracyM,
    source: input.source,
    consentAt: now,
    // Capturing is not verifying.
    verifiedAt: null,
  });

  /*
    And the owner row, which is NOT bookkeeping.

    `hasHouseholdLocation` is what tells the next capture whether it is a
    capture or a change, and the audit trail says "Location captured" or
    "Location changed" on the strength of it. In PostgreSQL the flag is a
    generated column and the version bump is a trigger, so both happen
    whether anyone remembers them; here they have to be written.

    Missing them is not a cosmetic bug. The first version of this refactor
    dropped these four lines while moving the write out of the action, and a
    second capture of the same household went on reporting itself as the
    first — an audit trail quietly asserting a household had never been
    located before. `reports.spec.ts` caught it.
  */
  const owner = store().owners.find((o) => o.id === ownerId);
  if (owner) {
    owner.hasHouseholdLocation = true;
    owner.locationSource = input.source;
    owner.locationVerifiedAt = null;
    owner.updatedAt = now;
    owner.version += 1;
  }

  return { ok: true };
}

/**
 * Why the viewer is currently allowed to see it, for display.
 *
 * Field staff should know their access came from the scan they just did and
 * will lapse, rather than assuming they can always see this.
 */
export async function locationAccessBasis(
  ownerId: string,
  viewer: LocationViewer | null,
): Promise<"capability" | "recent_scan" | "none"> {
  if (!viewer || !viewer.active) return "none";
  if (can({ role: viewer.role, active: viewer.active }, "view_exact_location")) return "capability";
  return (await canViewExactLocation(ownerId, viewer)) ? "recent_scan" : "none";
}
