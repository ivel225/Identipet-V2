import { store } from "@/lib/data/store";
import { listVaccinationsForPet } from "@/lib/data/repository";
import { actorFrom, record } from "@/lib/audit/record";
import { stampFor, toCsv } from "@/lib/reports/csv";
import { getApiViewer } from "@/lib/session/viewer";
import { can, formatAge, vaccinationStanding } from "@identipet/domain";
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
  const state = store();
  const now = new Date();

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
    rows = state.owners
      .filter((o) => !o.archivedAt)
      .map((owner) => {
        const point = state.householdLocations.get(owner.id);
        const petCount = state.pets.filter((p) => p.ownerId === owner.id && !p.archivedAt).length;
        return [
          owner.id,
          owner.fullName,
          owner.barangayName ?? "",
          owner.registrationStatus,
          petCount,
          point ? "yes" : "no",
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
    rows = state.pets
      .filter((p) => !p.archivedAt)
      .map((pet) => {
        const owner = state.owners.find((o) => o.id === pet.ownerId);
        const activeTag = state.tags.find((t) => t.petId === pet.id && t.status === "active");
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
          activeTag ? "yes" : "no",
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
    const live = state.pets.filter((p) => !p.archivedAt);
    rows = [];
    for (const pet of live) {
      const records = await listVaccinationsForPet(pet.id);
      const standing = vaccinationStanding(records, now);
      // Only what needs action. A report listing every up-to-date animal is a
      // report nobody opens.
      if (standing !== "overdue" && standing !== "due_soon") continue;

      const owner = state.owners.find((o) => o.id === pet.ownerId);
      const due = records
        .map((r) => r.nextDueDate)
        .filter((d): d is string => d !== null)
        .sort()[0];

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
