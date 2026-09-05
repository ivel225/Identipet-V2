-- ===========================================================================
-- "Not in the future" means not in the future HERE.
--
-- Two columns are constrained against `current_date`:
--
--   pets.birth_date                        <= current_date
--   vaccination_records.date_administered  <= current_date
--
-- `current_date` is read in the session's timezone, and every session that
-- reaches these tables is UTC: PostgREST sets `TimeZone=UTC`, and so does the
-- container. Cagayan de Oro is UTC+8.
--
-- So for eight hours out of every twenty-four — from local midnight until eight
-- in the morning, which is 16:00 to 23:59 UTC the previous day — the database
-- and the city disagree about what day it is, and the database refuses today.
--
--   at 23:00 UTC on the 5th:  current_date = 2026-09-05
--                             Manila       = 2026-09-06
--   a dose recorded as given on the 6th:  REJECTED as being in the future
--
-- A clinic opening early, or field personnel writing up the previous evening's
-- round before eight, would be told the date they had just lived through had
-- not happened. The application refused it first with the same rule written in
-- TypeScript, so the message a person actually saw was "Date administered must
-- be a real date that is not in the future" — which is not something you can
-- argue with, and not something you would think to report as a bug in a
-- timezone.
--
-- Nothing could catch it. Both rules agree for sixteen hours a day, so the test
-- suite is green whenever it happens to run; a run started between midnight and
-- eight would have gone red and read as a flake.
--
-- ## What this changes
--
-- The zone is NAMED rather than offset, because PostgreSQL has the timezone
-- database and `at time zone 'Asia/Manila'` says what it means in a constraint
-- somebody will read years from now. The TypeScript half uses a fixed +08:00 —
-- the Philippines has had no daylight saving since 1978 — because it also has
-- to run on React Native's Hermes, which may not carry timezone data.
-- `packages/domain/src/pilot-time.ts` records that asymmetry and why it is safe.
--
-- ## What this does not change
--
-- These constraints are evaluated on write, not continuously, which is what
-- makes a non-immutable expression usable in a CHECK at all. A row written
-- today stays valid tomorrow; the rule is "was not in the future when it was
-- recorded", which is what the clinic means.
-- ===========================================================================

alter table public.pets
  drop constraint if exists pets_birth_date_check;

alter table public.pets
  add constraint pets_birth_date_not_future
    check (birth_date is null or birth_date <= (now() at time zone 'Asia/Manila')::date);

comment on constraint pets_birth_date_not_future on public.pets is
  'An animal cannot be born after today, where today is the pilot city''s day rather than UTC''s.';

alter table public.vaccination_records
  drop constraint if exists vaccination_records_date_administered_check;

alter table public.vaccination_records
  add constraint vaccination_records_administered_not_future
    check (date_administered <= (now() at time zone 'Asia/Manila')::date);

comment on constraint vaccination_records_administered_not_future on public.vaccination_records is
  'A dose cannot be recorded as given after today, where today is the pilot city''s day rather than UTC''s. Recording one given THIS MORNING was refused for the first eight hours of every local day while this compared against UTC.';
