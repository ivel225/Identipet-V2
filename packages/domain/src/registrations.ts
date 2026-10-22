/**
 * Registrations by month and by year, for the dashboards.
 *
 * The database (or the fixture store) reduces the register to one row per
 * kind, month and archived-or-not; this turns those rows into what a screen
 * shows. Kept here so the console and the field app cannot count differently.
 *
 * Archived records are COUNTED, not dropped: an animal registered in March and
 * archived in June was still registered in March. They are kept apart from the
 * live ones, so a month reads "12 registered, 2 of them since archived" rather
 * than silently shrinking every time somebody tidies the register.
 *
 * A month is the pilot city's month (Asia/Manila), decided where the rows are
 * produced. Registration means the moment the record reached the register —
 * a capture made offline counts on the day it was sent, not the day it was
 * typed.
 */

export type RegistrationKind = "pet" | "owner";

/** One group from the register: how many of a kind were registered in a month. */
export interface RegistrationCountRow {
  kind: RegistrationKind;
  /** The month, as "YYYY-MM". */
  month: string;
  /** Whether these records have since been archived. */
  archived: boolean;
  registered: number;
}

/** Counts for one period. `pets` and `owners` are the live ones; archived are separate. */
export interface RegistrationTally {
  pets: number;
  petsArchived: number;
  owners: number;
  ownersArchived: number;
}

export interface RegistrationSummary {
  /** The year the months below belong to. */
  year: number;
  /** Every year with a registration, newest first, plus the chosen one. */
  years: number[];
  /** January to December of `year`; a month with nothing in it reads 0. */
  months: (RegistrationTally & { month: number })[];
  /** One row per year, newest first. */
  byYear: (RegistrationTally & { year: number })[];
  /** Everything archived, across all years. */
  archivedTotals: { pets: number; owners: number };
}

export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

function empty(): RegistrationTally {
  return { pets: 0, petsArchived: 0, owners: 0, ownersArchived: 0 };
}

function add(tally: RegistrationTally, row: RegistrationCountRow): void {
  if (row.kind === "pet") {
    if (row.archived) tally.petsArchived += row.registered;
    else tally.pets += row.registered;
  } else if (row.archived) {
    tally.ownersArchived += row.registered;
  } else {
    tally.owners += row.registered;
  }
}

/** "2026-03" → [2026, 3], or null for anything else. */
function parseMonth(month: string): [number, number] | null {
  const match = month.match(/^(\d{4})-(\d{2})/);
  if (!match) return null;
  const year = Number(match[1]);
  const m = Number(match[2]);
  return m >= 1 && m <= 12 ? [year, m] : null;
}

/** A requested year, if it is a sensible one; otherwise null. */
export function parseRegistrationYear(value: unknown): number | null {
  const year =
    typeof value === "string" && value.trim() !== ""
      ? Number(value)
      : typeof value === "number"
        ? value
        : NaN;
  return Number.isInteger(year) && year >= 2000 && year <= 2100 ? year : null;
}

export function summariseRegistrations(
  rows: readonly RegistrationCountRow[],
  year: number,
): RegistrationSummary {
  const months = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, ...empty() }));
  const years = new Map<number, RegistrationTally>();
  const archivedTotals = { pets: 0, owners: 0 };

  for (const row of rows) {
    const parsed = parseMonth(row.month);
    if (!parsed || row.registered <= 0) continue;
    const [rowYear, rowMonth] = parsed;

    if (rowYear === year) add(months[rowMonth - 1]!, row);

    const tally = years.get(rowYear) ?? empty();
    add(tally, row);
    years.set(rowYear, tally);

    if (row.archived) {
      if (row.kind === "pet") archivedTotals.pets += row.registered;
      else archivedTotals.owners += row.registered;
    }
  }

  const known = new Set([...years.keys(), year]);
  return {
    year,
    years: [...known].sort((a, b) => b - a),
    months,
    byYear: [...years.entries()]
      .sort(([a], [b]) => b - a)
      .map(([y, tally]) => ({ year: y, ...tally })),
    archivedTotals,
  };
}
