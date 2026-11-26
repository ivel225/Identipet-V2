import Link from "next/link";
import { PageHeader } from "@/components/ui/primitives";
import { PermissionDeniedState } from "@/components/ui/states";
import { HouseholdMap, type MapFocus } from "@/components/map/household-map";
import { getOwner, listBarangays } from "@/lib/data/repository";
import { getHouseholdLocation } from "@/lib/location/access";
import { requireCapability } from "@/lib/session/guard";
import { getViewer } from "@/lib/session/viewer";
import { can } from "@identipet/domain";

export const metadata = { title: "Household map" };

/**
 * The household map, optionally opened on one household.
 *
 * `?owner=<id>` is how "Show on the map" from a record arrives here. What the
 * URL carries is the owner id — which is already in the address of the record
 * the reader just came from — and NOT the coordinates.
 *
 * That distinction is the whole design. A `?lat=&lng=` link would put a
 * household's doorstep into browser history, into any proxy log on the way,
 * and into the `Referer` header of whatever loads next; the exact-location
 * gate exists precisely so those numbers only ever reach somebody entitled to
 * them. Resolving the point here, server-side, through the same
 * entitlement-checked read the owner record uses, keeps that true — and means
 * a link forwarded to a colleague who lacks the capability opens an ordinary
 * refusal rather than a map of somebody's house.
 */
export default async function MapPage({ searchParams }: PageProps<"/map">) {
  const { allowed } = await requireCapability("view_aggregate_map");
  if (!allowed) return <PermissionDeniedState what="the household map" />;

  // Seeing the map feature and seeing precise points are separate
  // entitlements. The data endpoint checks both; so does this page, so
  // somebody in that position gets a clear refusal rather than an empty map.
  const viewer = await getViewer();
  if (!viewer || !can(viewer, "view_exact_location")) {
    return <PermissionDeniedState what="exact household locations" />;
  }

  const params = await searchParams;
  const requested = typeof params.owner === "string" ? params.owner : undefined;

  const barangays = await listBarangays();

  /*
    The requested household, if there is one and it may be shown.

    Every step can decline and none of them explains itself differently: an
    owner that does not exist, one that is archived, one with no point on file,
    and one this viewer may not see all end the same way — the map opens on the
    city. Telling those apart would let somebody probe which households have
    been surveyed by watching where the map lands, which is itself information
    they should not have.
  */
  let focus: MapFocus | null = null;
  let focused: { id: string; fullName: string } | null = null;

  if (requested) {
    const owner = await getOwner(requested);
    if (owner && !owner.archivedAt) {
      /*
        The viewer is passed, and is NOT what gates this.

        Measured, not assumed: resolving the point as an administrator whoever
        is looking changed nothing any test could see, because the
        `view_exact_location` check at the top of this page has already refused
        anybody who should not be here. That check is the gate for a forwarded
        link; this argument is defence in depth behind it.

        Worth stating so nobody later "simplifies" it away as unused. It is the
        line that keeps this page honest if the page-level check is ever
        loosened — for instance to let a recent scan open the map, which it
        deliberately does not today.
      */
      const point = await getHouseholdLocation(owner.id, {
        id: viewer.profile.id,
        role: viewer.role,
        grants: viewer.grants,
        active: viewer.active,
      });
      if (point) {
        focus = { longitude: point.longitude, latitude: point.latitude, label: owner.fullName };
        focused = { id: owner.id, fullName: owner.fullName };
      }
    }
  }

  return (
    <>
      <PageHeader
        title="Household map"
        description="Registered household locations across the pilot area."
      />

      {focused ? (
        <p
          role="status"
          className="border-info/40 bg-info-soft text-info mb-4 rounded-xl border p-3 text-sm"
        >
          Centred on{" "}
          <Link href={`/owners/${focused.id}`} className="font-medium underline">
            {focused.fullName}
          </Link>
          &rsquo;s household. Pan or zoom out to see the rest of the register.
        </p>
      ) : null}

      {requested && !focused ? (
        /*
          One sentence for every reason. See above: distinguishing "no point on
          file" from "not yours to see" is the disclosure the gate prevents.
        */
        <p
          role="status"
          className="border-warning/40 bg-warning-soft text-warning mb-4 rounded-xl border p-3 text-sm"
        >
          That household has no location you can be shown, so the map is on the whole pilot area.
        </p>
      ) : null}

      <HouseholdMap barangays={barangays} focus={focus} />
    </>
  );
}
