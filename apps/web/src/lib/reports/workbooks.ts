import { NO_BARANGAY, type SummaryReportKind, type SummaryTable } from "./summary";
import type { XlsxColumnType, XlsxSheet } from "./xlsx";

/**
 * What each Excel export carries beyond its rows: key figures, shares, bars
 * and the About sheet that says how to read it. Kept apart from the routes so
 * it can be checked without a server, and from the writer so the writer stays
 * about Excel, not about pets.
 */

const SOURCE = "IdentiPet register, read at the moment of download.";

/** "Pet owners and pets by barangay" and "Summary by species and sex", as an analyst would hand them over. */
export function summaryWorkbook(
  kind: SummaryReportKind,
  table: SummaryTable,
  title: string,
  notes: string[],
  scope: string,
  generated: string,
): XlsxSheet {
  const n = (value: unknown) => (typeof value === "number" ? value : 0);
  const share = (part: number, whole: number) => (whole > 0 ? part / whole : 0);

  const common = [
    { label: "Report", text: title },
    { label: "Scope", text: scope },
    { label: "Generated", text: generated.replace(/^Generated /, "") },
    { label: "Source", text: SOURCE },
    {
      label: "Counting rules",
      text: "Live records only: archived households and animals are not counted. Every registration status is counted (draft, pending, verified, rejected), as on the dashboard. A pet is counted in its owner's barangay. A chosen year or month means the month each record was registered, in Philippine time.",
    },
  ];

  if (kind === "barangay-summary") {
    // Owners | Dog | Cat | (Other) — every count column after the name.
    const countColumns = table.headers.length - 1;
    const petColumns = countColumns - 1; // all but the owners column
    const petsIn = (row: readonly (string | number)[]) =>
      Array.from({ length: petColumns }, (_, i) => n(row[i + 2])).reduce((a, b) => a + b, 0);
    const allPets = petsIn(table.total);
    // Real barangays only: the "No barangay recorded" row is not one, though
    // its records still count in every total and share.
    const barangayRows = table.rows.filter((row) => row[0] !== NO_BARANGAY);
    const withRegistrations = barangayRows.filter((row) => n(row[1]) + petsIn(row) > 0).length;

    return {
      sheetName: "By barangay",
      title,
      notes,
      headers: [...table.headers, "Total Pets", "% of All Pets"],
      rows: table.rows.map((row) => [...row, petsIn(row), share(petsIn(row), allPets)]),
      total: [...table.total, allPets, allPets > 0 ? 1 : 0],
      percentColumns: [table.headers.length + 1],
      dataBars: [1, table.headers.length],
      highlights: [
        { label: "Pet owners", value: n(table.total[1]) },
        { label: "Total pets", value: allPets },
        { label: "Dogs", value: n(table.total[2]) },
        { label: "Cats", value: n(table.total[3]) },
        {
          label: "Barangays with registrations",
          value: `${withRegistrations} of ${barangayRows.length}`,
        },
      ],
      about: [
        ...common,
        {
          label: "Barangay",
          text: "Where the household lives. A barangay marked (inactive) has since been retired; its households keep it.",
        },
        { label: "No. of Pet Owner Registered", text: "Households registered in the barangay." },
        {
          label: "No. of Dog / No. of Cat",
          text: "Animals of that species registered to those households.",
        },
        { label: "Total Pets", text: "All animals in the barangay, every species." },
        {
          label: "% of All Pets",
          text: "The barangay's share of every animal in the report. The column adds up to 100%.",
        },
        {
          label: "Bars",
          text: "The shaded bars compare barangays at a glance; the longest bar is the largest value.",
        },
      ],
    };
  }

  // Species | FEMALE | MALE | (NOT RECORDED) | SUB TOTAL
  const subTotal = table.headers.length - 1;
  const grand = n(table.total[subTotal]);
  const bySex = (label: string) => {
    const i = table.headers.indexOf(label);
    return i < 0 ? 0 : n(table.total[i]);
  };
  const species = (label: string) => n(table.rows.find((row) => row[0] === label)?.[subTotal]);

  return {
    sheetName: "Summary",
    title,
    notes,
    headers: [...table.headers, "% OF TOTAL"],
    rows: table.rows.map((row) => [...row, share(n(row[subTotal]), grand)]),
    total: [...table.total, grand > 0 ? 1 : 0],
    percentColumns: [table.headers.length],
    dataBars: [subTotal],
    highlights: [
      { label: "Total pets", value: grand },
      { label: "Dogs", value: species("Dog") },
      { label: "Cats", value: species("Cat") },
      { label: "Female", value: bySex("FEMALE") },
      { label: "Male", value: bySex("MALE") },
    ],
    about: [
      ...common,
      {
        label: "FEMALE / MALE",
        text: "Animals of that sex. A NOT RECORDED column appears only when some animal was saved before sex was required.",
      },
      { label: "SUB TOTAL", text: "Every animal of the species." },
      { label: "% OF TOTAL", text: "The species' share of all animals in the report." },
    ],
  };
}

/** What every column of the three registers means. */
const REGISTER_COLUMNS: Record<string, Record<string, string>> = {
  owners: {
    full_name: "The registered owner.",
    barangay: "Where the household lives.",
    pet_count: "Live animals registered to the household.",
    has_household_location: "Whether a map point was recorded for the household.",
    longitude:
      "Exact point, shown only to staff allowed to see exact locations; otherwise restricted.",
    latitude:
      "Exact point, shown only to staff allowed to see exact locations; otherwise restricted.",
    registered_on: "The date the household reached the register (Philippine time).",
  },
  pets: {
    name: "The animal's name.",
    species: "Dog, cat or other.",
    breed: "As recorded.",
    sex: "Male or female. Not recorded: saved before sex was required; staff choose one when they next edit the animal.",
    age: "Worked out from the birth date on the day of download.",
    owner_name: "The registered owner.",
    barangay: "The owner's barangay.",
    has_active_tag: "Whether the animal wears a working IdentiPet tag.",
    registered_on: "The date the animal reached the register (Philippine time).",
  },
  "vaccinations-due": {
    pet_name: "The animal's name.",
    species: "Dog, cat or other.",
    owner_name: "The registered owner.",
    barangay: "The owner's barangay.",
    vaccination_status: "Overdue, due soon (within 30 days), up to date or no record.",
    earliest_next_due: "The soonest date a vaccine falls due.",
  },
};

/**
 * How each register column is read in Excel. Every column not listed (names,
 * breeds, addresses, identifiers) is written exactly as stored.
 */
const REGISTER_TYPES: Record<string, Record<string, XlsxColumnType>> = {
  owners: {
    has_household_location: "yesNo",
    registered_on: "date",
  },
  pets: {
    species: "code",
    sex: "code",
    has_active_tag: "yesNo",
    registered_on: "date",
  },
  "vaccinations-due": {
    species: "code",
    vaccination_status: "code",
    earliest_next_due: "date",
  },
};

export function registerColumnTypes(kind: string): Record<string, XlsxColumnType> {
  return REGISTER_TYPES[kind] ?? {};
}

export function registerAbout(
  kind: string,
  title: string,
  scope: string,
  generated: string,
  headers: readonly string[],
  friendly: (header: string) => string,
): { label: string; text: string }[] {
  const columns = REGISTER_COLUMNS[kind] ?? {};
  return [
    { label: "Report", text: title },
    { label: "Scope", text: scope },
    { label: "Generated", text: generated.replace(/^Generated /, "") },
    { label: "Source", text: SOURCE },
    {
      label: "Personal data",
      text: "This file names people and households. Keep it on office devices and delete it when the work it was taken for is done. The download is recorded in the audit log.",
    },
    ...headers.filter((h) => columns[h]).map((h) => ({ label: friendly(h), text: columns[h]! })),
  ];
}
