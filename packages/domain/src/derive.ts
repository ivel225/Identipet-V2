import { pilotToday } from "./pilot-time";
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
  if (!birthDate || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate)) return null;

  /*
    Both sides are CALENDAR DATES in the pilot's timezone, and neither is an
    instant. This was computed entirely in UTC — `born` at UTC midnight against
    `now.getUTCFullYear/Month/Date()` — which is the same eight-hour hole
    `pilot-time.ts` exists for, arriving in a derivation rather than in a
    validation or a display, which is why the earlier fixes went past it.

    Cagayan de Oro is UTC+8, so for the first eight hours of every local day
    the UTC date is still yesterday's. Two things followed, both measured:

      * a puppy born TODAY read "Unknown" until eight in the morning, because
        its birth date was strictly after a `now` that had not reached midnight
        UTC. Registering it was fixed once already — `pets.birth_date` had this
        hole in its own rule — so the record saved and the age refused to
        resolve;
      * an animal turning three months TODAY read as 2 months until eight,
        because `getUTCDate()` was still the previous day. Three months is the
        usual threshold for a first rabies dose, so the one screen that answers
        "is this animal old enough" answered no on the morning it became yes.

    Comparing dates rather than instants is the same correction
    `isAfterPilotToday` documents: the question is "how many whole months have
    passed here", and turning both sides into timestamps to answer it is how
    the hole got in.
  */
  const today = pilotToday(now.getTime());
  if (birthDate > today) return null;

  const [bornYear, bornMonth, bornDay] = birthDate.split("-").map(Number) as [
    number,
    number,
    number,
  ];
  const [nowYear, nowMonth, nowDay] = today.split("-").map(Number) as [number, number, number];

  let months = (nowYear - bornYear) * 12 + (nowMonth - bornMonth);
  if (nowDay < bornDay) months -= 1;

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
 * The latest dose of each vaccine an animal has had, ignoring archived rows.
 *
 * Shared by the standing badge, the due list and the due report, so the three
 * cannot disagree about which dose decides. See `vaccinationStanding` for why
 * only the latest dose counts.
 */
type VaccinationSchedule = Pick<
  VaccinationRecord,
  "archivedAt" | "vaccineName" | "dateAdministered" | "nextDueDate"
>;

export function latestDoses<T extends VaccinationSchedule>(records: readonly T[]): T[] {
  /*
    The latest dose of each vaccine, and only that one.

    Recording a booster does not touch the dose before it — both stay on the
    record, as a clinical history must. Taking the soonest due date across ALL
    of them therefore kept the old dose's long-passed due date in play: a dog
    given its rabies booster on time read "Overdue" for the rest of its life,
    and an overdue list built on that would send staff chasing animals that
    are up to date. A dose a later dose has followed is not overdue.

    The conservative rule still holds ACROSS vaccines — current on one and
    overdue on another is overdue — which is what "worst case" was for.
    Names are compared ignoring case and surrounding space, because "Other
    (type the name)" means the same vaccine can arrive typed two ways.
  */
  const latest = new Map<string, T>();
  for (const record of records) {
    if (record.archivedAt !== null) continue;
    const key = record.vaccineName.trim().toLowerCase();
    const held = latest.get(key);
    const later =
      !held ||
      record.dateAdministered > held.dateAdministered ||
      // Two doses on one day: keep the sooner due date, the cautious reading.
      (record.dateAdministered === held.dateAdministered &&
        (record.nextDueDate ?? "9999-12-31") < (held.nextDueDate ?? "9999-12-31"));
    if (later) latest.set(key, record);
  }

  return [...latest.values()];
}

/** One vaccine that needs action, for the due list. */
export interface DueVaccine {
  vaccineName: string;
  nextDueDate: string;
  standing: "overdue" | "due_soon";
}

/**
 * The vaccines an animal is overdue or due soon for, soonest first.
 *
 * Empty for an animal that needs nothing. Uses the same latest-dose rule and
 * the same pilot-day arithmetic as the badge, so an animal on the due list
 * always carries the matching badge.
 */
export function dueVaccines(
  records: readonly VaccinationRecord[],
  now: Date = new Date(),
): DueVaccine[] {
  const pilotDay = pilotToday(now.getTime());
  const due: DueVaccine[] = [];

  for (const dose of latestDoses(records)) {
    const date = dose.nextDueDate;
    if (date === null || !DATE_ONLY.test(date)) continue;
    const days = daysFrom(pilotDay, date);
    if (days < 0)
      due.push({ vaccineName: dose.vaccineName, nextDueDate: date, standing: "overdue" });
    else if (days <= DUE_SOON_DAYS)
      due.push({ vaccineName: dose.vaccineName, nextDueDate: date, standing: "due_soon" });
  }

  return due.sort((a, b) => (a.nextDueDate < b.nextDueDate ? -1 : 1));
}

/**
 * Vaccination currency for a pet, from its records.
 *
 * Deliberately conservative: any record already past its due date makes the
 * pet overdue, even if a different vaccine is current. Staff need the worst
 * case, not an average.
 */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whole days from one calendar date to another, both `YYYY-MM-DD`.
 *
 * Anchored at UTC midnight on both sides, so the subtraction is an exact
 * number of days rather than a duration that depends on what time it is.
 */
function daysFrom(fromDate: string, toDate: string): number {
  return Math.round(
    (Date.parse(`${toDate}T00:00:00Z`) - Date.parse(`${fromDate}T00:00:00Z`)) / DAY,
  );
}

export function vaccinationStanding(
  records: readonly VaccinationSchedule[],
  now: Date = new Date(),
): VaccinationStanding {
  const latest = latestDoses(records);

  // A latest dose that schedules no booster contributes nothing: that course
  // is complete, whatever the doses before it said.
  const live = latest.filter((r) => r.nextDueDate !== null);

  if (live.length === 0) return "none";

  /*
    The soonest due DATE, compared as a date rather than as an instant.

    ISO dates sort correctly as strings, so the earliest is just the smallest.
    Malformed values are skipped, as they were before — a record whose due date
    cannot be read must not silently become the one that decides.
  */
  let soonest: string | null = null;

  for (const record of live) {
    const due = record.nextDueDate;
    if (due === null || !DATE_ONLY.test(due)) continue;
    if (soonest === null || due < soonest) soonest = due;
  }

  if (soonest === null) return "none";

  /*
    Measured against the pilot's day, not the server's clock.

    This compared UTC midnight of the due date against `Date.now()`, so how
    many days remained depended on the time of day — and Cagayan de Oro is
    UTC+8. A dose due TODAY read "Due soon" until eight in the morning and
    "Overdue" for the rest of it: the same animal, the same day, changing
    category mid-morning with nothing having happened.

    It was also wrong in the same direction all day. A dose due today is not
    past its due date, so it is not overdue; overdue starts the day after.
    Which of those two words appears decides whether an animal goes on the
    chase-now list or the follow-up-later one, and in a rabies programme the
    gap between those lists is measured in weeks of exposure.

    This is the third time this project has found the same UTC-versus-Manila
    mistake — see `pilot-time.ts`, which exists because of the first two.
  */
  const daysUntilDue = daysFrom(pilotToday(now.getTime()), soonest);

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
