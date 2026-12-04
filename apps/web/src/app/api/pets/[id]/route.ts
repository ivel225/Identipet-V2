import { ServerTiming } from "@/lib/perf/server-timing";
import {
  getOwner,
  getPet,
  listTagsForPet,
  listVaccinationHistoryForPet,
} from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import {
  formatAge,
  vaccinationStanding,
  type DevicePetDetail,
  type DeviceTagSummary,
  type DeviceVaccination,
  missingPetInfo,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/pets/:id — one animal's record, as /pets/[id] shows it.
 *
 * The register lists had a chevron on every row and nothing behind it. This is
 * what the row opens.
 *
 * ## What it carries, and what it leaves out
 *
 * The animal, its household's NAME, its vaccination history and the collars it
 * has held. Not the owner's contact details — those belong to the household's
 * own record, which is one tap further and is where the browser puts them too.
 *
 * Archived vaccinations are included, because the web page shows them: a
 * clinical history with corrections silently removed is a history that cannot
 * be audited. They carry `archivedAt` on the row that supersedes them, and the
 * screen renders them as superseded rather than current.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  // The server's share of this request, for performance timing (`Server-Timing`).
  const timing = new ServerTiming();
  const viewer = await timing.db(getApiViewer(request));

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const pet = await timing.db(getPet(id));

  if (!pet) {
    /*
      404 for a pet that does not exist AND for one this viewer cannot read.
      Row Level Security answers the second case as an empty result, and
      distinguishing the two here would turn the endpoint into a way of asking
      whether a given id is in the register.
    */
    return Response.json({ error: "not_found", message: "No such animal." }, { status: 404 });
  }

  const [owner, vaccinations, tags] = await timing.db(
    Promise.all([
      getOwner(pet.ownerId),
      listVaccinationHistoryForPet(pet.id),
      listTagsForPet(pet.id),
    ]),
  );

  const body: DevicePetDetail = {
    id: pet.id,
    createdAt: pet.createdAt,
    name: pet.name,
    species: pet.species,
    breed: pet.breed,
    markings: pet.distinguishingMarks,
    age: formatAge(pet.birthDate),
    sex: pet.sex,
    birthDate: pet.birthDate,
    version: pet.version,
    archivedAt: pet.archivedAt,
    archiveReason: pet.archiveReason,
    photoId: pet.photoPath,
    color: pet.color,
    ownerId: pet.ownerId,
    ownerName: owner?.fullName ?? "Unknown owner",
    registrationStatus: pet.registrationStatus,
    // Standing is computed from the CURRENT records, so the history below is
    // filtered for it exactly as the web page filters it.
    vaccination: vaccinationStanding(vaccinations.filter((v) => v.archivedAt === null)),
    missing: missingPetInfo(pet),
    vaccinations: vaccinations.map((v): DeviceVaccination => ({
      id: v.id,
      vaccineName: v.vaccineName,
      dateAdministered: v.dateAdministered,
      nextDueDate: v.nextDueDate,
      dose: v.dose,
      manufacturer: v.manufacturer,
      batchLot: v.batchLot,
      administeredBy: v.administeredBy,
      facility: v.facility,
      notes: v.notes,
      archivedAt: v.archivedAt,
    })),
    tags: tags.map((tag): DeviceTagSummary => ({
      id: tag.id,
      /*
          The printed label, or the id's first characters when a tag has none.
          NEVER the token: that exists on the chip and as a hash here, and a
          record page is not a place to hand one back.
        */
      label: tag.label ?? `Tag ${tag.id.slice(0, 8)}`,
      status: tag.status,
      issuedAt: tag.issuedAt,
    })),
  };

  return timing.apply(Response.json(body, { headers: { "Cache-Control": "no-store, private" } }));
}
