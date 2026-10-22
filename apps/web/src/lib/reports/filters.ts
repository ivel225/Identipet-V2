import { compareBarangayNames, pilotDateOf } from "@identipet/domain";

/**
 * Which slice of the register a CSV export covers: one barangay, one year,
 * one month of that year — any combination, or none.
 *
 * What "year" and "month" mean depends on the report, and the export says so
 * in its own columns:
 *
 *   * Owners and pets — the month the record was REGISTERED (reached the
 *     register), in the pilot city's time.
 *   * Vaccinations due — the month the vaccination falls DUE.
 *
 * Parsed strictly. A filter that was asked for and could not be understood is
 * refused, never ignored: an export that silently covered the whole register
 * when one barangay was asked for is a report nobody notices is wrong.
 */
export interface ReportFilters {
  barangayId: string | null;
  year: number | null;
  /** 1–12. Only ever set together with `year`. */
  month: number | null;
}

export type ParsedFilters = { ok: true; filters: ReportFilters } | { ok: false; message: string };

export const NO_FILTERS: ReportFilters = { barangayId: null, year: null, month: null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseReportFilters(params: URLSearchParams): ParsedFilters {
  const barangay = params.get("barangay")?.trim() || null;
  const yearText = params.get("year")?.trim() || null;
  const monthText = params.get("month")?.trim() || null;

  if (barangay !== null && !UUID.test(barangay)) {
    return { ok: false, message: "Unknown barangay." };
  }

  let year: number | null = null;
  if (yearText !== null) {
    year = /^\d{4}$/.test(yearText) ? Number(yearText) : NaN;
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      return { ok: false, message: "The year must be a four-digit year." };
    }
  }

  let month: number | null = null;
  if (monthText !== null) {
    month = /^\d{1,2}$/.test(monthText) ? Number(monthText) : NaN;
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      return { ok: false, message: "The month must be from 1 to 12." };
    }
    // "March" on its own is every March ever; nobody files a report that way.
    if (year === null) return { ok: false, message: "Choose a year to go with the month." };
  }

  return { ok: true, filters: { barangayId: barangay, year, month } };
}

/** Whether a "YYYY-MM-DD…" date falls in the chosen year and month. No period passes everything. */
export function dateInPeriod(date: string | null | undefined, filters: ReportFilters): boolean {
  if (filters.year === null) return true;
  if (!date) return false;
  const match = date.match(/^(\d{4})-(\d{2})/);
  if (!match) return false;
  if (Number(match[1]) !== filters.year) return false;
  return filters.month === null || Number(match[2]) === filters.month;
}

/** Whether an instant (a `created_at`) falls in the period, on the pilot city's calendar. */
export function instantInPeriod(instant: string, filters: ReportFilters): boolean {
  if (filters.year === null) return true;
  return dateInPeriod(pilotDateOf(instant), filters);
}

/**
 * Barangay first, in the register's order, then by name. A row with no
 * barangay goes last rather than first, so the file opens on real places.
 */
export function compareReportRows(
  a: { barangay: string; name: string },
  b: { barangay: string; name: string },
): number {
  if (a.barangay !== b.barangay) {
    if (!a.barangay) return 1;
    if (!b.barangay) return -1;
    const byPlace = compareBarangayNames(a.barangay, b.barangay);
    if (byPlace !== 0) return byPlace;
  }
  return a.name.localeCompare(b.name, "en", { sensitivity: "base" });
}

/** For the file name: "-bulua-2026-09", or "" with no filters. */
export function filterSuffix(filters: ReportFilters, barangayName: string | null): string {
  const parts: string[] = [];
  if (barangayName) {
    const slug = barangayName
      .toLowerCase()
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (slug) parts.push(slug);
  }
  if (filters.year !== null) {
    parts.push(
      filters.month === null
        ? String(filters.year)
        : `${filters.year}-${String(filters.month).padStart(2, "0")}`,
    );
  }
  return parts.length > 0 ? `-${parts.join("-")}` : "";
}
