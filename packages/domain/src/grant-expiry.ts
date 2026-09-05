/**
 * When a dated permission exception stops being in force.
 *
 * One rule, in one place, because there are three parties who have to agree
 * about it and they had all been deciding separately: the form an
 * administrator types a date into, the Row Level Security that enforces the
 * grant, and the session that decides whether the interface offers the control.
 *
 * ## What went wrong, twice, in opposite directions
 *
 * `profile_capability_grants.expires_at` is a `timestamptz` and the write put
 * the administrator's `YYYY-MM-DD` straight into it. PostgreSQL reads a bare
 * date as MIDNIGHT AT THE START of that day, so `has_capability`'s
 * `expires_at > now()` refused from the first second of the day the exception
 * was meant to still cover. An exception granted "until Thursday" was dead all
 * Thursday.
 *
 * The session, meanwhile, rebuilt an instant from the stored value by appending
 * `T23:59:59Z` to it. That works on a bare date and the fixture backend stores
 * one — but PostgREST returns a full timestamp, so the expression became
 * `"2026-09-04T00:00:00+00:00T23:59:59Z"`, which is an Invalid Date, and
 * `NaN < now` is false. Every dated exception was therefore treated by the
 * interface as having NO expiry, permanently.
 *
 * Together those two produced the failure the session's own comment says must
 * not happen: the /users screen listed a permission against somebody's name
 * indefinitely while every request that used it was refused.
 *
 * ## The rule
 *
 * A grant expires at the END of the stated day, in the pilot's own timezone,
 * and the column stores that INSTANT rather than a date. An instant is what a
 * `timestamptz` is for; keeping a date in it meant every reader had to invent
 * the missing half, and the two readers invented different halves.
 *
 * ## Why a fixed offset rather than a timezone database
 *
 * The Philippines has observed UTC+8 with no daylight saving since 1978, and
 * this register serves one city. A fixed shift is therefore exact here, needs
 * no `Intl` timezone support on React Native's Hermes, and cannot fail
 * differently on the server and the phone. A deployment covering more than one
 * zone would need a real lookup, and would need to decide whose day it is
 * measuring — which is a product question, not a formatting one.
 */

/*
  The zone lives in `pilot-time.ts`, which is also where the vaccination and
  birth-date rules read it from. It was declared here first, when a grant's
  expiry was the only thing that needed to know what day it is locally; a
  second copy would be the same mistake this file exists to have fixed.
*/
import { PILOT_UTC_OFFSET_MINUTES } from "./pilot-time";

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The instant a grant dated `date` stops being in force.
 *
 * @param date `YYYY-MM-DD`, as the form supplies it.
 * @returns an ISO instant at the last millisecond of that day in the pilot's
 *   timezone, or null if the input is not a date this can convert — a caller
 *   passing something else gets "no expiry" rather than a silent Invalid Date,
 *   because that is the failure this module exists to have stopped.
 */
export function grantExpiryInstant(date: string | null): string | null {
  if (!date) return null;
  if (!DATE_ONLY.test(date)) return null;

  const parsed = new Date(`${date}T23:59:59.999+08:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/**
 * The calendar date a stored expiry belongs to, for display.
 *
 * The inverse of the above, in the pilot's timezone — so a grant an
 * administrator dated the 10th reads back as the 10th on the screen, rather
 * than as the 9th or the 11th depending on where the reader's browser is.
 *
 * Accepts a bare date unchanged, so a record written before this existed still
 * renders rather than showing "Invalid Date" to somebody reviewing permissions.
 */
export function grantExpiryDate(stored: string | null): string | null {
  if (!stored) return null;
  if (DATE_ONLY.test(stored)) return stored;

  const parsed = new Date(stored);
  if (Number.isNaN(parsed.getTime())) return null;

  const shifted = new Date(parsed.getTime() + PILOT_UTC_OFFSET_MINUTES * 60_000);
  return shifted.toISOString().slice(0, 10);
}

/**
 * Whether a stored expiry has passed.
 *
 * The single question both session paths ask, so the fixture backend and the
 * PostgreSQL backend cannot answer it differently — which is precisely what
 * they were doing.
 *
 * A bare date is accepted and read as the end of that day in the pilot's
 * timezone, matching `grantExpiryInstant`, so a value written before this
 * module existed is treated the way the administrator meant rather than as
 * midnight or as never.
 *
 * An unparseable value counts as EXPIRED. The alternative is what shipped: a
 * value nobody can read silently granting a permission forever. Failing closed
 * costs somebody a control they should have had, which an administrator can
 * see and fix; failing open costs a household's privacy, which nobody sees.
 */
export function isGrantExpired(stored: string | null, now: number = Date.now()): boolean {
  if (!stored) return false;

  const instant = DATE_ONLY.test(stored) ? grantExpiryInstant(stored) : stored;
  if (!instant) return true;

  const at = new Date(instant).getTime();
  if (Number.isNaN(at)) return true;

  return at < now;
}
