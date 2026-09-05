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
