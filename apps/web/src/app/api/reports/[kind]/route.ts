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
  type ReportFilters,
} from "@/lib/reports/filters";
import { getApiViewer } from "@/lib/session/viewer";
import { detailPdfDownload, renderTablePdf } from "@/lib/reports/pdf";
import {
  friendlyHeader,
  renderXlsx,
  XLSX_CONTENT_TYPE,
  XLSX_MAX_BYTES,
  XLSX_MAX_ROWS,
  xlsxRefusal,
  xlsxTooHeavyMessage,
  xlsxTooLargeMessage,
} from "@/lib/reports/xlsx";
import { registerAbout, registerColumnTypes, summaryWorkbook } from "@/lib/reports/workbooks";
import { reportBarangayName } from "@/lib/reports/barangay-name";
import {
  barangaySummary,
  isSummaryReportKind,
  speciesSummary,
  SUMMARY_REPORTS,
  type SummaryOwner,
  type SummaryPet,
  type SummaryReportKind,
} from "@/lib/reports/summary";
import {
  can,
  dueVaccines,
  formatAge,
  latestDoses,
  MONTH_NAMES,
  petSexLabel,
  pilotDateOf,
  pilotTimestampOf,
  REPORT_KINDS,
  vaccinationStanding,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/reports/[kind] — report downloads.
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

  if (!isReportKind(kind) && !isSummaryReportKind(kind)) {
    const available = [...SUMMARY_REPORTS.map((r) => r.kind), ...REPORTS];
    return Response.json(
      { error: "unknown_report", message: `Unknown report. Available: ${available.join(", ")}.` },
      { status: 404 },
    );
  }

  const format = request.nextUrl.searchParams.get("format") ?? "csv";
  if (format !== "csv" && format !== "pdf" && format !== "xlsx") {
    return Response.json(
      { error: "bad_format", message: "The format must be csv, xlsx or pdf." },
      { status: 400 },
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
    so a month's registrations add up to the dashboard's figure; and a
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
  // The name the report files print: the PSGC name, not the stored one.
  const place = barangayName ? reportBarangayName(barangayName) : null;

  const owners = [...liveOwners, ...archivedOwners];
  const pets = [...livePets, ...archivedPets];
  const ownersById = new Map(owners.map((o) => [o.id, o]));
  if (
    ownersById.size !== owners.length ||
    new Set(pets.map((pet) => pet.id)).size !== pets.length
  ) {
    return incompleteReport();
  }
  if (isSummaryReportKind(kind)) {
    return summaryExport({
      kind,
      format,
      viewer,
      filters,
      barangayName,
      place,
      barangays,
      owners,
      pets,
    });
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
      "full_name",
      "barangay",
      "pet_count",
      "has_household_location",
      "longitude",
      "latitude",
      "registered_on",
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
            owner.fullName,
            barangay,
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
          ],
        };
      });
  } else if (kind === "pets") {
    headers = [
      "name",
      "species",
      "breed",
      "sex",
      "age",
      "owner_name",
      "barangay",
      "has_active_tag",
      "registered_on",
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
            pet.name,
            pet.species,
            pet.breed ?? "",
            // Male / Female; pets saved before sex was required print
            // "Not recorded" rather than a code nobody can choose any more.
            petSexLabel(pet.sex),
            formatAge(pet.birthDate, now),
            owner?.fullName ?? "",
            barangay,
            activeTagPetIds.has(pet.id) ? "yes" : "no",
            pilotDateOf(pet.createdAt) ?? "",
          ],
        };
      });
  } else {
    // vaccinations-due — the report the pilot actually runs on.
    headers = [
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
  // Sorted on the stored name, so the order is unchanged; printed with the report name.
  const placeColumn = headers.indexOf("barangay");
  const rows = keyed
    .sort(compareReportRows)
    .map((entry) =>
      entry.row.map((cell, i) =>
        i === placeColumn && typeof cell === "string" ? reportBarangayName(cell) : cell,
      ),
    );

  const filename = `identipet-${kind}${filterSuffix(filters, place)}-${stampFor(now)}.${format}`;
  // Refuse downloads that are too large before recording an audit entry.
  let workbook: Uint8Array | null = null;
  let pdf: Response | null = null;
  if (format !== "csv") {
    const period =
      filters.year === null
        ? kind === "vaccinations-due"
          ? "animals overdue or due within 30 days"
          : "all dates"
        : `${kind === "vaccinations-due" ? "due" : "registered"} in ${periodLabel(filters)}`;
    const title = REPORT_KINDS.find((r) => r.kind === kind)!.name;
    const extras = `${kind === "vaccinations-due" ? "" : " Includes archived records."}${
      kind === "owners"
        ? includeCoordinates
          ? " Contains exact household coordinates."
          : " Coordinates are restricted."
        : ""
    }`;
    const scope = `${place ?? "Every barangay"}, ${period}.${extras}`;
    const notes = ["IdentiPet · City Veterinary Office", scope, generatedNote(now)];
    if (format === "pdf") {
      pdf = detailPdfDownload(filename, title, notes, headers, rows);
      if (!pdf.ok) return pdf;
    } else {
      if (rows.length > XLSX_MAX_ROWS) return xlsxRefusal(xlsxTooLargeMessage(rows.length));
      workbook = renderXlsx({
        sheetName: title,
        title,
        notes: [
          ...notes.slice(0, 2),
          `${generatedNote(now)} · ${rows.length.toLocaleString("en-PH")} records`,
        ],
        headers,
        rows,
        columnTypes: registerColumnTypes(kind),
        about: registerAbout(kind, title, scope, generatedNote(now), headers, friendlyHeader),
      });
      if (workbook.length > XLSX_MAX_BYTES) {
        return xlsxRefusal(xlsxTooHeavyMessage(workbook.length));
      }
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
      { field: "format", before: null, after: format },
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

  if (pdf) return pdf;
  if (workbook) {
    return new Response(workbook.buffer as ArrayBuffer, {
      status: 200,
      headers: {
        "Content-Type": XLSX_CONTENT_TYPE,
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store, private",
      },
    });
  }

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

/**
 * The two count reports, as Excel, CSV or PDF. Same gate, same filters and the same
 * audit entry as the registers; only counts leave, so there is no coordinate
 * question to answer.
 */
async function summaryExport({
  kind,
  format,
  viewer,
  filters,
  barangayName,
  place,
  barangays,
  owners,
  pets,
}: {
  kind: SummaryReportKind;
  format: "csv" | "pdf" | "xlsx";
  viewer: NonNullable<Awaited<ReturnType<typeof getApiViewer>>>;
  filters: ReportFilters;
  barangayName: string | null;
  place: string | null;
  barangays: readonly { id: string; name: string }[];
  owners: readonly SummaryOwner[];
  pets: readonly SummaryPet[];
}) {
  const now = new Date();
  const table =
    kind === "barangay-summary"
      ? barangaySummary(barangays, owners, pets, filters)
      : speciesSummary(owners, pets, filters, { dogsAndCatsOnly: format !== "csv" });
  const report = SUMMARY_REPORTS.find((r) => r.kind === kind)!;

  await record({
    actor: actorFrom(viewer),
    action: "report.exported",
    entityTable: "reports",
    entityId: null,
    reason: `Exported ${kind}`,
    changes: [
      { field: "report", before: null, after: kind },
      { field: "format", before: null, after: format },
      { field: "rows", before: null, after: String(table.rows.length) },
      { field: "barangay", before: null, after: barangayName ?? "all" },
      { field: "period", before: null, after: periodKey(filters) },
    ],
  });

  const filename = `identipet-${kind}${filterSuffix(filters, place)}-${stampFor(now)}.${format}`;
  const headers = {
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store, private",
  };

  if (format === "csv") {
    return new Response(streamCsv(table.headers, [...table.rows, table.total]), {
      status: 200,
      headers: { ...headers, "Content-Type": "text/csv; charset=utf-8" },
    });
  }

  const period = filters.year === null ? "all dates" : `registered in ${periodLabel(filters)}`;
  const notes = [
    "IdentiPet · City Veterinary Office",
    `Covers ${place ?? "every barangay"}, ${period}. Archived records are not counted.`,
    ...(kind === "barangay-summary"
      ? ["Only dogs and cats are included in animal counts."]
      : [
          "Only dogs and cats are included. Animals without a recorded sex are excluded from this report.",
        ]),
    generatedNote(now),
  ];

  if (format === "xlsx") {
    const workbook = renderXlsx(
      summaryWorkbook(
        kind,
        table,
        report.name,
        notes,
        `${place ?? "Every barangay"}, ${period}.`,
        generatedNote(now),
      ),
    );
    return new Response(workbook.buffer as ArrayBuffer, {
      status: 200,
      headers: { ...headers, "Content-Type": XLSX_CONTENT_TYPE },
    });
  }

  const pdf = renderTablePdf({
    heading: report.name,
    notes,
    band: kind === "barangay-summary" ? "PET OWNERS AND PETS BY BARANGAY" : "SUMMARY",
    columns: table.headers.map((label, i) => ({
      label,
      align: i === 0 ? "left" : "right",
      weight:
        i === 0 ? (kind === "barangay-summary" ? 2 : 2.4) : kind === "barangay-summary" ? 1.3 : 1.2,
    })),
    rows: table.rows,
    total: table.total,
  });
  return new Response(pdf.buffer as ArrayBuffer, {
    status: 200,
    headers: { ...headers, "Content-Type": "application/pdf" },
  });
}

/** "2026" or "March 2026". */
function periodLabel(filters: ReportFilters): string {
  return filters.month === null
    ? String(filters.year)
    : `${MONTH_NAMES[filters.month - 1]} ${filters.year}`;
}

function generatedNote(now: Date): string {
  return `Generated ${pilotTimestampOf(now.getTime()) ?? ""} (Philippine time)`;
}

function periodKey(filters: ReportFilters): string {
  if (filters.year === null) return "all";
  if (filters.month === null) return String(filters.year);
  return `${filters.year}-${String(filters.month).padStart(2, "0")}`;
}
