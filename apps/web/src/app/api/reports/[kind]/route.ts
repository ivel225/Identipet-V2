import {
  listActiveTags,
  listArchivedOwners,
  listArchivedPets,
  listBarangays,
  listOwners,
  listPets,
  listVaccinationsForPet,
} from "@/lib/data/repository";
import { listAllHouseholdPoints } from "@/lib/location/access";
import { actorFrom, record } from "@/lib/audit/record";
import { stampFor, streamCsv } from "@/lib/reports/csv";
import {
  compareReportRows,
  dateInPeriod,
  filterSuffix,
  instantInPeriod,
  parseReportFilters,
} from "@/lib/reports/filters";
import { getApiViewer } from "@/lib/session/viewer";
import {
  can,
  dueVaccines,
  formatAge,
  latestDoses,
  pilotDateOf,
  vaccinationStanding,
} from "@identipet/domain";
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

function incompleteReport() {
  return Response.json(
    {
      error: "incomplete_report",
      message: "The office could not read the complete report. Try again.",
    },
    { status: 503, headers: { "Cache-Control": "no-store" } },
  );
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

  const parsed = parseReportFilters(request.nextUrl.searchParams);
  if (!parsed.ok) {
    return Response.json({ error: "bad_filter", message: parsed.message }, { status: 400 });
  }
  const filters = parsed.filters;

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

    Archived records are read too. The owner and pet registers include them,
    marked, so a month's registrations add up to the dashboard's figure; and a
    live pet whose household was archived still needs its barangay.
  */
  const sources = await Promise.all([
    listOwners({}, true),
    listArchivedOwners(),
    listPets({}, true),
    listArchivedPets(),
    kind === "pets" ? listActiveTags() : Promise.resolve([]),
    kind === "owners" && includeCoordinates
      ? listAllHouseholdPoints({
          id: viewer.profile.id,
          role: viewer.role,
          grants: viewer.grants,
          active: viewer.active,
        })
      : Promise.resolve(new Map()),
    listBarangays(),
  ]).catch(() => null);
  if (!sources) return incompleteReport();
  const [liveOwners, archivedOwners, livePets, archivedPets, activeTags, points, barangays] =
    sources;

  const barangayName = filters.barangayId
    ? (barangays.find((b) => b.id === filters.barangayId)?.name ?? null)
    : null;
  if (filters.barangayId && !barangayName) {
    return Response.json({ error: "bad_filter", message: "Unknown barangay." }, { status: 400 });
  }

  const owners = [...liveOwners, ...archivedOwners];
  const pets = [...livePets, ...archivedPets];
  const ownersById = new Map(owners.map((o) => [o.id, o]));
  if (
    ownersById.size !== owners.length ||
    new Set(pets.map((pet) => pet.id)).size !== pets.length
  ) {
    return incompleteReport();
  }
  const activeTagPetIds = new Set(activeTags.map((t) => t.petId));
  const inBarangay = (barangayId: string | null | undefined) =>
    filters.barangayId === null || barangayId === filters.barangayId;

  const petCounts = new Map<string, number>();
  for (const pet of livePets) {
    petCounts.set(pet.ownerId, (petCounts.get(pet.ownerId) ?? 0) + 1);
  }

  let headers: string[];
  /** Each row carries its sort key until the end, when it is dropped. */
  let keyed: { barangay: string; name: string; row: unknown[] }[];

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
      "registered_on",
      "archived",
      "archived_on",
    ];
    keyed = owners
      .filter((o) => inBarangay(o.barangayId) && instantInPeriod(o.createdAt, filters))
      .map((owner) => {
        const point = points.get(owner.id);
        const barangay = owner.barangayName ?? "";
        return {
          barangay,
          name: owner.fullName,
          row: [
            owner.id,
            owner.fullName,
            barangay,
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
            pilotDateOf(owner.createdAt) ?? "",
            owner.archivedAt ? "yes" : "no",
            owner.archivedAt ? (pilotDateOf(owner.archivedAt) ?? "") : "",
          ],
        };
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
      "registered_on",
      "archived",
      "archived_on",
    ];
    keyed = pets
      .filter((pet) => {
        const owner = ownersById.get(pet.ownerId);
        return inBarangay(owner?.barangayId) && instantInPeriod(pet.createdAt, filters);
      })
      .map((pet) => {
        const owner = ownersById.get(pet.ownerId);
        const barangay = owner?.barangayName ?? "";
        return {
          barangay,
          name: pet.name,
          row: [
            pet.id,
            pet.name,
            pet.species,
            pet.breed ?? "",
            pet.sex,
            formatAge(pet.birthDate, now),
            pet.registrationStatus,
            owner?.fullName ?? "",
            barangay,
            activeTagPetIds.has(pet.id) ? "yes" : "no",
            pilotDateOf(pet.createdAt) ?? "",
            pet.archivedAt ? "yes" : "no",
            pet.archivedAt ? (pilotDateOf(pet.archivedAt) ?? "") : "",
          ],
        };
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
    keyed = [];
    /*
      Live animals only. An archived animal is not going to be vaccinated, and
      a chase list that sends somebody to a household for one is worse than
      no list.
    */
    for (const pet of livePets) {
      const owner = ownersById.get(pet.ownerId);
      if (!inBarangay(owner?.barangayId)) continue;

      const records = await listVaccinationsForPet(pet.id);
      const standing = vaccinationStanding(records, now);
      /*
        From the latest dose of each vaccine, as the badge is. Taking the
        soonest date across every dose reported a booster's predecessor — a
        date already dealt with — as the one to chase.
      */
      let due: string | undefined;
      if (filters.year === null) {
        // Only what needs action. A report listing every up-to-date animal is
        // a report nobody opens.
        if (standing !== "overdue" && standing !== "due_soon") continue;
        due = dueVaccines(records, now)[0]?.nextDueDate;
      } else {
        /*
          With a period chosen, it is the list of what falls DUE in it —
          including what is still up to date today, so a month can be planned.
          Every vaccine's next due date is checked, not only the soonest, and
          not only those inside the coming thirty days: a rabies booster due
          next January is exactly what a January plan is for.
        */
        due = latestDoses(records)
          .map((dose) => dose.nextDueDate)
          .filter((date): date is string => date !== null && dateInPeriod(date, filters))
          .sort()[0];
        if (!due) continue;
      }

      const barangay = owner?.barangayName ?? "";
      keyed.push({
        barangay,
        name: pet.name,
        row: [
          pet.id,
          pet.name,
          pet.species,
          owner?.fullName ?? "",
          barangay,
          standing === "overdue"
            ? "overdue"
            : standing === "due_soon"
              ? "due soon"
              : standing === "current"
                ? "up to date"
                : "no record",
          due ?? "",
        ],
      });
    }
  }

  // By barangay, in the register's order, then by name.
  const rows = keyed.sort(compareReportRows).map((entry) => entry.row);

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
      { field: "barangay", before: null, after: barangayName ?? "all" },
      {
        field: "period",
        before: null,
        after:
          filters.year === null
            ? "all"
            : filters.month === null
              ? String(filters.year)
              : `${filters.year}-${String(filters.month).padStart(2, "0")}`,
      },
    ],
  });

  const filename = `identipet-${kind}${filterSuffix(filters, barangayName)}-${stampFor(now)}.csv`;

  return new Response(streamCsv(headers, rows), {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      // An export is a snapshot of PII. It must not sit in any shared cache.
      "Cache-Control": "no-store, private",
    },
  });
}
