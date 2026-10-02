import {
  listActiveTags,
  listOwners,
  listPets,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { listAllHouseholdPoints } from "@/lib/location/access";
import { actorFrom, record } from "@/lib/audit/record";
import { stampFor, toCsv } from "@/lib/reports/csv";
import { getApiViewer } from "@/lib/session/viewer";
import { can, dueVaccines, formatAge, vaccinationStanding } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/reports/[kind] — CSV extracts.
 *
 * Three rules, all of which have bitten real systems:
 *
 * 1. `export_reports` is required. An export is the highest-leverage read in
 *    the app: one request, the whole register, and it leaves the system in a
 *    file nobody can revoke.
 *
 * 2. Precise coordinates are included ONLY for a requester who also holds
 *    `view_exact_location`. Otherwise the column still appears — so the shape
 *    of the file is stable for whoever consumes it — carrying "restricted"
 *    rather than a value. Dropping the column silently would let someone
 *    conclude the households have no location on file.
 *
 * 3. Every export is audited, recording what was taken and by whom. An export
 *    that leaves no trace is indistinguishable from a leak after the fact.
 */

const REPORTS = ["owners", "pets", "vaccinations-due"] as const;
type ReportKind = (typeof REPORTS)[number];

function isReportKind(value: string): value is ReportKind {
  return (REPORTS as readonly string[]).includes(value);
}

export async function GET(request: NextRequest, context: { params: Promise<{ kind: string }> }) {
  const { kind } = await context.params;
  /*
    getApiViewer, never getViewer. The latter falls back to administrator when
    no cookie is set — a UI convenience that, on an API route, hands the entire
    register to a caller carrying no credential at all. This route returned 200
    with every household and its exact coordinates to an anonymous request
    until that was found by probing it.
  */
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "export_reports")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to export reports." },
      { status: 403 },
    );
  }

  if (!isReportKind(kind)) {
    return Response.json(
      { error: "unknown_report", message: `Unknown report. Available: ${REPORTS.join(", ")}.` },
      { status: 404 },
    );
  }

  const includeCoordinates = can(viewer, "view_exact_location");
  const now = new Date();

  /*
    Everything the three reports draw on, in a handful of queries rather than
    one per row. The vaccination read below is still per pet, because
    vaccination standing is computed by `vaccinationStanding` and the only way
    to push it into SQL would be to write the rule a second time.

    `listAllHouseholdPoints` is the only path to exact coordinates: the column
    is revoked from `authenticated`, and the function behind it re-checks
    `export_reports` AND `view_exact_location` inside the database and records
    the bulk read. For anybody without the second capability it returns
    nothing, which is the same answer `includeCoordinates` produces below —
    the gate is checked in both places on purpose, because this is the request
    that hands over every household at once.
  */
  const [owners, pets, activeTags, points] = await Promise.all([
    listOwners(),
    listPets(),
    listActiveTags(),
    includeCoordinates
      ? listAllHouseholdPoints({ id: viewer.profile.id, role: viewer.role, active: viewer.active })
      : Promise.resolve(new Map()),
  ]);

  const ownersById = new Map(owners.map((o) => [o.id, o]));
  const activeTagPetIds = new Set(activeTags.map((t) => t.petId));

  const petCounts = new Map<string, number>();
  for (const pet of pets) {
    if (pet.archivedAt) continue;
    petCounts.set(pet.ownerId, (petCounts.get(pet.ownerId) ?? 0) + 1);
  }

  let headers: string[];
  let rows: unknown[][];

  if (kind === "owners") {
    headers = [
      "owner_id",
      "full_name",
      "barangay",
      "registration_status",
      "pet_count",
      "has_household_location",
      "longitude",
      "latitude",
    ];
    rows = owners
      .filter((o) => !o.archivedAt)
      .map((owner) => {
        const point = points.get(owner.id);
        return [
          owner.id,
          owner.fullName,
          owner.barangayName ?? "",
          owner.registrationStatus,
          petCounts.get(owner.id) ?? 0,
          /*
            Whether a point EXISTS is an ordinary owner column
            (`has_household_location`), not gated coordinate data — so it is
            reported truthfully even to somebody who may not see the values.
            Reading it from `points` instead would have made this column read
            "no" for every household whenever the caller lacked the
            capability, which is a different and false statement.
          */
          owner.hasHouseholdLocation ? "yes" : "no",
          // The column is always present; only the value is withheld.
          includeCoordinates ? (point?.longitude ?? "") : "restricted",
          includeCoordinates ? (point?.latitude ?? "") : "restricted",
        ];
      });
  } else if (kind === "pets") {
    headers = [
      "pet_id",
      "name",
      "species",
      "breed",
      "sex",
      "age",
      "registration_status",
      "owner_name",
      "barangay",
      "has_active_tag",
    ];
    rows = pets
      .filter((p) => !p.archivedAt)
      .map((pet) => {
        const owner = ownersById.get(pet.ownerId);
        return [
          pet.id,
          pet.name,
          pet.species,
          pet.breed ?? "",
          pet.sex,
          formatAge(pet.birthDate, now),
          pet.registrationStatus,
          owner?.fullName ?? "",
          owner?.barangayName ?? "",
          activeTagPetIds.has(pet.id) ? "yes" : "no",
        ];
      });
  } else {
    // vaccinations-due — the report the pilot actually runs on.
    headers = [
      "pet_id",
      "pet_name",
      "species",
      "owner_name",
      "barangay",
      "vaccination_status",
      "earliest_next_due",
    ];
    const live = pets.filter((p) => !p.archivedAt);
    rows = [];
    for (const pet of live) {
      const records = await listVaccinationsForPet(pet.id);
      const standing = vaccinationStanding(records, now);
      // Only what needs action. A report listing every up-to-date animal is a
      // report nobody opens.
      if (standing !== "overdue" && standing !== "due_soon") continue;

      const owner = ownersById.get(pet.ownerId);
      /*
        From the latest dose of each vaccine, as the badge is. Taking the
        soonest date across every dose reported a booster's predecessor — a
        date already dealt with — as the one to chase.
      */
      const due = dueVaccines(records, now)[0]?.nextDueDate;

      rows.push([
        pet.id,
        pet.name,
        pet.species,
        owner?.fullName ?? "",
        owner?.barangayName ?? "",
        standing === "overdue" ? "overdue" : "due soon",
        due ?? "",
      ]);
    }
  }

  await record({
    actor: actorFrom(viewer),
    action: "report.exported",
    entityTable: "reports",
    entityId: null,
    reason: `Exported ${kind}`,
    changes: [
      { field: "report", before: null, after: kind },
      { field: "rows", before: null, after: String(rows.length) },
      {
        field: "coordinates",
        before: null,
        after: includeCoordinates ? "included" : "restricted",
      },
    ],
  });

  const filename = `identipet-${kind}-${stampFor(now)}.csv`;

  return new Response(toCsv(headers, rows), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      // An export is a snapshot of PII. It must not sit in any shared cache.
      "Cache-Control": "no-store, private",
    },
  });
}
