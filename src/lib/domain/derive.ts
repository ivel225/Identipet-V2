import type { VaccinationRecord, VaccinationStanding } from "./types";

/** Milliseconds in a day. */
const DAY = 86_400_000;

/**
 * Derived age in whole months. Age is never stored — a stored age is wrong
 * the day after it is written.
 *
 * Returns null when the birth date is unknown, which is common for rescued
 * and surrendered animals and must stay representable rather than defaulting
 * to zero.
 */
export function ageInMonths(birthDate: string | null, now: Date = new Date()): number | null {
  if (!birthDate) return null;

  const born = new Date(`${birthDate}T00:00:00Z`);
  if (Number.isNaN(born.getTime())) return null;
  if (born.getTime() > now.getTime()) return null;

  let months =
    (now.getUTCFullYear() - born.getUTCFullYear()) * 12 + (now.getUTCMonth() - born.getUTCMonth());

  if (now.getUTCDate() < born.getUTCDate()) months -= 1;

  return Math.max(0, months);
}

/** "2 years 3 months", "7 months", or "Unknown". */
export function formatAge(birthDate: string | null, now: Date = new Date()): string {
  const months = ageInMonths(birthDate, now);
  if (months === null) return "Unknown";

  const years = Math.floor(months / 12);
  const remainder = months % 12;

  if (years === 0) return remainder === 1 ? "1 month" : `${remainder} months`;

  const yearPart = years === 1 ? "1 year" : `${years} years`;
  if (remainder === 0) return yearPart;

  return `${yearPart} ${remainder === 1 ? "1 month" : `${remainder} months`}`;
}

const DUE_SOON_DAYS = 30;

/**
 * Vaccination currency for a pet, from its records.
 *
 * Deliberately conservative: any record already past its due date makes the
 * pet overdue, even if a different vaccine is current. Staff need the worst
 * case, not an average.
 */
export function vaccinationStanding(
  records: readonly VaccinationRecord[],
  now: Date = new Date(),
): VaccinationStanding {
  const live = records.filter((r) => r.archivedAt === null && r.nextDueDate !== null);

  if (live.length === 0) return "none";

  let soonest = Infinity;

  for (const record of live) {
    const due = new Date(`${record.nextDueDate}T00:00:00Z`).getTime();
    if (Number.isNaN(due)) continue;
    if (due < soonest) soonest = due;
  }

  if (soonest === Infinity) return "none";

  const daysUntilDue = Math.floor((soonest - now.getTime()) / DAY);

  if (daysUntilDue < 0) return "overdue";
  if (daysUntilDue <= DUE_SOON_DAYS) return "due_soon";
  return "current";
}

export const STANDING_LABELS: Record<VaccinationStanding, string> = {
  current: "Up to date",
  due_soon: "Due soon",
  overdue: "Overdue",
  none: "No records",
};
