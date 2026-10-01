import {
  getOwner,
  listArchivedOwners,
  listArchivedPets,
  listRemovedStockTags,
} from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import { can, type DeviceArchive, type DeviceArchivedRecord } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/archive — everything put away, with Restore, for the field app.
 *
 * Nothing in IdentiPet is deleted. Households and animals are archived, tags
 * are removed from storage by deactivating them, and each leaves its row in
 * place with a reason. The console gathers them on one page so a mistake is
 * undone from one screen rather than by remembering a record's address — and
 * the phone needs that more than the browser does, because it can now archive
 * a record, and an archived record leaves every list the app can search.
 *
 * Each section is gated separately, as the page gates them: records behind
 * `edit_verified_records`, removed tags behind `manage_tags`. Somebody with
 * neither is refused outright rather than handed three empty lists.
 *
 * A collar retired from an animal is NOT here. It is that animal's history,
 * not something removed, and restoring it would make a replaced tag answer
 * scans again.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const mayRestoreRecords = can(viewer, "edit_verified_records");
  const mayRestoreTags = can(viewer, "manage_tags");

  if (!mayRestoreRecords && !mayRestoreTags) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to see the archive." },
      { status: 403 },
    );
  }

  const [owners, pets, tags] = await Promise.all([
    mayRestoreRecords ? listArchivedOwners() : Promise.resolve([]),
    mayRestoreRecords ? listArchivedPets() : Promise.resolve([]),
    mayRestoreTags ? listRemovedStockTags() : Promise.resolve([]),
  ]);

  // Each animal's household, archived or not — the row says whose animal it is,
  // which is the only way to tell two dogs called Bantay apart in a list.
  const households = new Map<string, string>();
  for (const owner of await Promise.all(
    [...new Set(pets.map((pet) => pet.ownerId))].map((ownerId) => getOwner(ownerId)),
  )) {
    if (owner) households.set(owner.id, owner.fullName);
  }

  const body: DeviceArchive = {
    owners: owners.map((owner): DeviceArchivedRecord => ({
      id: owner.id,
      title: owner.fullName,
      meta: owner.addressLine,
      archivedAt: owner.archivedAt,
      archiveReason: owner.archiveReason,
    })),
    pets: pets.map((pet): DeviceArchivedRecord => ({
      id: pet.id,
      title: pet.name,
      meta: households.get(pet.ownerId) ?? null,
      archivedAt: pet.archivedAt,
      archiveReason: pet.archiveReason,
    })),
    tags: tags.map((tag) => ({
      id: tag.id,
      label: tag.label ?? `Tag ${tag.id.slice(0, 8)}`,
      status: tag.status,
      issuedAt: tag.issuedAt,
    })),
    mayRestoreRecords,
    mayRestoreTags,
  };

  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
