/**
 * What day it is where this register is used.
 *
 * Cagayan de Oro is UTC+8. A server, a container and a test runner are all
 * routinely UTC. Those two facts disagree for eight hours out of every
 * twenty-four — from 16:00 UTC until midnight, it is already tomorrow in
 * Cagayan de Oro — and every rule of the form "not in the future" has to pick
 * one of them.
 *
 * ## What picking UTC cost
 *
 * `vaccination_records.date_administered` is constrained `<= current_date`, and
 * the matching Zod rule compares midnight UTC of the entered date against
 * `Date.now()`. Both mean "today, in UTC". So between midnight and eight in the
 * morning, local time, a clinic recording a dose given TODAY had the date
 * refused as being in the future — by the form, and by the database behind it
 * if anything got past the form. `pets.birth_date` had the same rule and the
 * same eight-hour hole: a puppy born this morning could not be registered until
 * eight o'clock.
 *
 * Nothing in the test suite could see it. Every test runs at whatever time it
 * runs, and for sixteen hours a day the two answers agree — so the suite was
 * green, and would have gone red only on a run started between midnight and
 * eight, where it would have read as a flake.
 *
 * ## Why a fixed offset rather than a timezone database
 *
 * The Philippines has observed UTC+8 with no daylight saving since 1978, and
 * this register serves one city. A fixed shift is therefore exact here, needs
 * no `Intl` timezone data on React Native's Hermes, and cannot resolve
 * differently on the server and on a phone. A deployment covering more than one
 * zone would need a real lookup and would first have to decide whose day it is
 * measuring — a product question, not a formatting one.
 *
 * The SQL side uses `(now() at time zone 'Asia/Manila')::date` rather than the
 * offset, because PostgreSQL has the zone database and naming the zone reads
 * better in a constraint. The two agree for as long as the offset holds, which
 * is the same condition this module already depends on.
 */

/** The pilot's timezone, named for the reader. */
export const PILOT_TIME_ZONE = "Asia/Manila";

/** Its offset from UTC, in minutes. Fixed — see the note above. */
export const PILOT_UTC_OFFSET_MINUTES = 8 * 60;

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Today's calendar date in the pilot's timezone, as `YYYY-MM-DD`.
 *
 * @param now epoch milliseconds, injectable so a test can stand somewhere
 *   other than the moment it happens to run — which is the only way to test a
 *   rule whose defect is visible for eight hours a day.
 */
export function pilotToday(now: number = Date.now()): string {
  return new Date(now + PILOT_UTC_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10);
}

/**
 * The instant the pilot's day began, as an ISO string.
 *
 * For "how many scans today", which is a question about the working day in
 * Cagayan de Oro and not about UTC's.
 *
 * The dashboard computed this as `new Date(); setHours(0, 0, 0, 0)` — the
 * SERVER's local midnight. On a UTC container that is eight in the morning
 * locally, so the figure counted from 08:00 and missed everything scanned
 * before it; before eight it reached back past yesterday's whole working day
 * and counted that instead. It also meant the number depended on the host's
 * `TZ`, so a developer's machine and the container disagreed about it.
 */
export function pilotDayStartInstant(now: number = Date.now()): string {
  return new Date(`${pilotToday(now)}T00:00:00+08:00`).toISOString();
}

/**
 * The calendar date an instant falls on, where the register is used.
 *
 * The inverse of the above, for a backend that filters a list in memory rather
 * than asking the database for a range.
 */
export function pilotDateOf(instant: string): string | null {
  const at = new Date(instant).getTime();
  if (Number.isNaN(at)) return null;
  return pilotToday(at);
}

/**
 * An instant as the wall clock reads it where the register is used, to the
 * minute: `YYYY-MM-DD HH:MM`.
 *
 * `pilotDateOf` answers "which day", which is enough for a record that carries
 * a date. This is for the places that show a TIME, and there were two, both
 * showing UTC:
 *
 *   * the dashboard's "Recent scans" list rendered
 *     `new Date(occurredAt).toISOString()`, so a scan taken at half past nine
 *     in the morning read 01:30 — and for anything scanned before eight, the
 *     DATE was yesterday's. The "scans today" figure directly above it is
 *     computed from `pilotDayStartInstant`, so the page contradicted itself:
 *     a count that says three, over a list dated yesterday.
 *   * the CSV filename stamp, so a report exported at 07:14 on the seventh was
 *     called `...2026-09-06T2314.csv`. An office that files exports by day gets
 *     one filed under the wrong day, and the only clue is inside the file.
 *
 * Neither could be caught by a test that runs at whatever time it runs: for
 * sixteen hours out of twenty-four the date halves agree, and the eight hours
 * where they do not are the early shift.
 *
 * Accepts epoch milliseconds as well as a string, because the CSV stamp already
 * holds a `Date` and converting it back to ISO only to parse it again would be
 * a second place for the format to drift.
 */
export function pilotTimestampOf(instant: string | number): string | null {
  const at = typeof instant === "number" ? instant : new Date(instant).getTime();
  if (Number.isNaN(at)) return null;

  return new Date(at + PILOT_UTC_OFFSET_MINUTES * 60_000)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
}

/**
 * Whether a calendar date is after today, where the register is used.
 *
 * Compares DATES rather than instants, which is what a date field means: the
 * question a clinic is asking is "has this day happened yet here", and turning
 * both sides into timestamps to answer it is how the eight-hour hole got in.
 *
 * A malformed date is not "in the future" — it is not a date at all, and the
 * caller's own format check is what refuses it. Answering true here would give
 * a wrong reason for a right refusal.
 */
export function isAfterPilotToday(date: string, now: number = Date.now()): boolean {
  if (!DATE_ONLY.test(date)) return false;
  return date > pilotToday(now);
}

/**
 * Whether an instant falls inside an inclusive range of PILOT calendar dates.
 *
 * The map's "registered from / to" filters asked this by slicing ten
 * characters off a UTC timestamp, which gives the UTC date. Cagayan de Oro is
 * UTC+8, so a household registered at 02:00 local was filed under the previous
 * day, and a planner filtering "registered from the 6th" silently lost every
 * registration made in the first eight hours of the 6th. Early field work and
 * an overnight outbox drain both land squarely in that window.
 *
 * An unreadable instant is outside every range rather than inside all of them.
 * A row whose timestamp cannot be read should not appear in a filtered result
 * claiming to be a specific span of days.
 */
export function pilotDateWithin(instant: string, from?: string, to?: string): boolean {
  const on = pilotDateOf(instant);
  if (on === null) return false;
  if (from && on < from) return false;
  if (to && on > to) return false;
  return true;
}
