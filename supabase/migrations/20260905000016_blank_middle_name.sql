-- ===========================================================================
-- A middle name that is present but blank.
--
-- `full_name` is a generated column and the schema calls it "one canonical
-- target" for search and duplicate detection. Its expression is
--
--   btrim(first || ' ' || coalesce(btrim(middle) || ' ', '') || last)
--
-- which reads a NULL middle name correctly and an EMPTY one badly: `btrim('')`
-- is `''`, so the coalesce yields a bare space and the name comes out with two
-- spaces in the middle of it. `'Ana', '', 'Reyes'` stores `'Ana  Reyes'`, and
-- the outer btrim cannot help — it trims the ends, not the middle. A middle
-- name of only spaces does the same.
--
-- ## Why that matters, given the application cannot currently produce it
--
-- `optionalText` in the Zod schemas turns an empty string into NULL before any
-- write, and the sync RPC wraps the payload field in `nullif(…, '')`. So no
-- path in this application writes a blank middle name today. The database
-- accepts one anyway, and three things could put one there: a direct insert, a
-- data import, or a future write path that forgets the transform. None of them
-- would announce it.
--
-- What it would cost: the household becomes unfindable by its own name.
-- `listOwners` searches `full_name ilike '%Ana Reyes%'`, which does not match
-- `'Ana  Reyes'`. The duplicate check survives — pg_trgm treats runs of
-- whitespace as one separator, so the trigram sets are identical and the two
-- names score 1.0 — but the search does not, and a registration clerk looking
-- for a household they registered would be told it does not exist.
--
-- It is also a place where the two backends disagree. The fixture store builds
-- the name with `[first, middle, last].filter(Boolean).join(" ")`, which drops
-- an empty string and produces `'Ana Reyes'`. That divergence is the class of
-- defect this project keeps finding, and it is cheaper to make unreachable than
-- to remember.
--
-- ## Why a CHECK rather than a smarter generated column
--
-- Collapsing whitespace inside the expression would fix the value for any
-- input, and would mean dropping and rebuilding a generated column and the
-- trigram GIN index that sits on it. This constraint makes the bad input
-- unreachable instead, which is the same outcome for every row the database
-- will accept and is reversible without touching the column.
--
-- It matches what the application already guarantees, which is the point:
-- a rule the code keeps and the schema does not is a rule that lasts until
-- somebody writes a second code path.
--
-- No existing row violates it — checked against the seeded database before
-- writing this — so it applies without a data fix.
-- ===========================================================================

alter table public.owners
  add constraint owners_middle_name_not_blank
    check (middle_name is null or btrim(middle_name) <> '');

comment on constraint owners_middle_name_not_blank on public.owners is
  'A middle name is absent or real. A blank one puts two spaces in the generated full_name, which makes the household unfindable by its own name.';
