import { getOwner, listPetsForOwner, listVaccinationsForPet } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import {
  formatAge,
  vaccinationStanding,
  type DeviceOwnerDetail,
  type DevicePetSummary,
  missingOwnerInfo,
  missingPetInfo,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/owners/:id — one household's record, as /owners/[id] shows it.
 *
 * ## Contact details are here, and are not in the list
 *
 * That is the web page's own division and this mirrors it. The list is an
 * index somebody scans; the record is the thing they opened deliberately, and
 * the browser shows its number and email to every signed-in member of staff.
 *
 * It is worth naming the apparent inconsistency rather than leaving somebody
 * to find it: `/api/scan/resolve` WITHHOLDS contact details from field
 * personnel. The two answer different questions. A scan identifies an animal
 * found in the street, whose household the scanner has no prior business with;
 * opening a household in the register is the register itself.
 *
 * ## What is still not here
 *
 * The coordinates. `Owner` has none by construction — they come from
 * `get_household_location`, which re-checks `view_exact_location` on every
 * call — so `hasHouseholdLocation` says only that a pin EXISTS. The map is
 * where a pin is looked at, and it asks the endpoint that checks for it.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const { id } = await context.params;
  const owner = await getOwner(id);

  if (!owner) {
    // 404 for absent and for unreadable alike — see the note in the pet route.
    return Response.json({ error: "not_found", message: "No such household." }, { status: 404 });
  }

  const pets = await listPetsForOwner(owner.id);

  const animals: DevicePetSummary[] = await Promise.all(
    pets.map(async (pet) => ({
      id: pet.id,
      createdAt: pet.createdAt,
      name: pet.name,
      species: pet.species,
      breed: pet.breed,
      color: pet.color,
      markings: pet.distinguishingMarks,
      age: formatAge(pet.birthDate),
      ownerName: owner.fullName,
      registrationStatus: pet.registrationStatus,
      vaccination: vaccinationStanding(await listVaccinationsForPet(pet.id)),
      missing: missingPetInfo(pet),
    })),
  );

  const body: DeviceOwnerDetail = {
    id: owner.id,
    createdAt: owner.createdAt,
    name: owner.fullName,
    address: [owner.addressLine, owner.barangayName].filter(Boolean).join(", ") || null,
    registrationStatus: owner.registrationStatus,
    hasHouseholdLocation: owner.hasHouseholdLocation,
    missing: missingOwnerInfo(owner),
    contactNumber: owner.contactNumber,
    email: owner.email,
    barangayName: owner.barangayName,
    firstName: owner.firstName,
    middleName: owner.middleName,
    lastName: owner.lastName,
    addressLine: owner.addressLine,
    barangayId: owner.barangayId,
    version: owner.version,
    archivedAt: owner.archivedAt,
    archiveReason: owner.archiveReason,
    pets: animals,
  };

  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}
