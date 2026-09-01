import "server-only";
import { store } from "@/lib/data/store";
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

export function canViewExactLocation(ownerId: string, viewer: LocationViewer | null): boolean {
  if (!viewer || !viewer.active) return false;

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
export function getHouseholdLocation(
  ownerId: string,
  viewer: LocationViewer | null,
): HouseholdLocation | null {
  if (!canViewExactLocation(ownerId, viewer)) return null;
  return store().householdLocations.get(ownerId) ?? null;
}

/**
 * Why the viewer is currently allowed to see it, for display.
 *
 * Field staff should know their access came from the scan they just did and
 * will lapse, rather than assuming they can always see this.
 */
export function locationAccessBasis(
  ownerId: string,
  viewer: LocationViewer | null,
): "capability" | "recent_scan" | "none" {
  if (!viewer || !viewer.active) return "none";
  if (can({ role: viewer.role, active: viewer.active }, "view_exact_location")) return "capability";
  return canViewExactLocation(ownerId, viewer) ? "recent_scan" : "none";
}
