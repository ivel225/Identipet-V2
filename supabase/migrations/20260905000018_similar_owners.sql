-- ===========================================================================
-- Duplicate detection, in the database.
--
-- `findPossibleDuplicateOwners` has always fetched the whole register and
-- ranked it in TypeScript. `repository.supabase.ts` said so and called it "a
-- deliberate first step, not the end state", giving the reason: "doing it in
-- SQL means the two backends could rank differently, and the parity test exists
-- precisely to catch that."
--
-- That reason has been discharged. `pnpm check:trigram-parity` scores 2,485
-- realistic name pairs in both implementations and compares them — and running
-- it for the first time found the mirror genuinely wrong, splitting words at
-- every non-ASCII letter, which made `similarity('Nuñez', 'Nu ez')` 1.0 in
-- TypeScript and 0.333 in PostgreSQL. With that fixed and gated, moving the
-- ranking into SQL can no longer change which households get flagged.
--
-- ## Why it is worth moving
--
-- Two records for one household mean two rabies histories for the same animals
-- and a coverage count that overstates the pilot. The check runs on every
-- registration, so it is on the path a clerk waits on — and it was O(n) in the
-- size of the register, with the whole register crossing the wire to be sorted
-- in a Node process. `performance.spec.ts` budgets this path and names it as
-- the first thing expected to go quadratic.
--
-- ## The name being compared is NOT `full_name`
--
-- This is the detail that would silently change behaviour if it were missed.
-- `canonicalName(first, last)` is what both backends compare, and it omits the
-- middle name deliberately — recorded inconsistently as full, initial or
-- nothing, so including it makes "Maria C. Santos" and "Maria Santos" look less
-- alike than they are, which is the wrong direction for a duplicate check.
--
-- `owners.full_name` DOES include the middle name, and the trigram index from
-- migration 002 is on it. So that index cannot serve this query, and using it
-- would mean quietly comparing different strings. `owner_match_name` is the
-- expression the rule actually uses, and it gets its own index.
--
-- ## What the function returns
--
-- Ids and scores, not owner rows. The caller fetches the matched households
-- through the ordinary read path, which is where the column list that keeps
-- `household_location` out of every query lives — so there is exactly one place
-- that knows which columns an application may select, rather than a second one
-- here that could drift into naming a revoked one.
--
-- SECURITY INVOKER, so `owners_select` decides which households are visible.
-- A definer function here would rank the whole table for anybody.
-- ===========================================================================

-- The string the duplicate rule compares. Mirrors `canonicalName` in
-- packages/domain/src/similarity.ts: first and last name only, trimmed,
-- internal whitespace collapsed, lowercased.
create or replace function public.owner_match_name(p_first text, p_last text)
returns text
language sql
immutable
-- IMMUTABLE and no search_path setting: it touches no tables and must be
-- inlinable, because an index is built on it.
as $$
  select lower(btrim(regexp_replace(coalesce(p_first, '') || ' ' || coalesce(p_last, ''), '\s+', ' ', 'g')));
$$;

comment on function public.owner_match_name is
  'The first-and-last name the duplicate check compares. Excludes the middle name on purpose — see migration 018.';

/*
  The index this query needs, on the expression it actually uses.

  Migration 002's index is on `full_name`, which carries the middle name, so it
  cannot answer this. Both indexes are kept: `full_name`'s serves the substring
  SEARCH in `listOwners`, this one serves duplicate RANKING.
*/
create index owners_match_name_trgm_idx
  on public.owners
  using gin (public.owner_match_name(first_name, last_name) extensions.gin_trgm_ops);

/**
 * Households whose first-and-last name is close to a candidate.
 *
 * @param p_name      the candidate name, as `canonicalName` builds it.
 * @param p_exclude   an owner to leave out — the record being edited.
 * @param p_threshold the score at or above which a match is reported. Passed in
 *                    rather than hardcoded so `DUPLICATE_NAME_THRESHOLD` in the
 *                    domain package remains the single place it is decided.
 */
create or replace function public.find_similar_owners(
  p_name      text,
  p_exclude   uuid default null,
  p_threshold real default 0.45
)
returns table (owner_id uuid, score real, exact boolean)
language sql
stable
security invoker
set search_path = public, extensions, pg_temp
as $$
  with needle as (
    select lower(btrim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g'))) as value
  )
  select
    o.id,
    /*
      An exact match scores 1 regardless of what the trigram measure says, and
      the TypeScript does the same. Two identical names can score below 1 on
      trigrams — a very short name shares few windows — and a duplicate that
      the check declines to call exact is the case this whole feature exists
      for.
    */
    case
      when public.owner_match_name(o.first_name, o.last_name) = n.value then 1::real
      else similarity(public.owner_match_name(o.first_name, o.last_name), n.value)
    end as score,
    public.owner_match_name(o.first_name, o.last_name) = n.value as exact
  from public.owners o
  cross join needle n
  where o.archived_at is null
    and (p_exclude is null or o.id <> p_exclude)
    -- Fewer than three characters is not a name to match on; the TypeScript
    -- returns nothing for the same reason, and without this a two-letter
    -- surname would rank the entire register.
    and length(n.value) >= 3
    and (
      public.owner_match_name(o.first_name, o.last_name) = n.value
      or similarity(public.owner_match_name(o.first_name, o.last_name), n.value) >= p_threshold
    )
  /*
    EXACT leads the ordering, not the score.

    Sorting on score alone did not put an identical name first, because
    `similarity` reaches 1 whenever two different strings share a trigram set —
    `similarity('dela cruz', 'dela cruz cruz')` is 1, and dela Cruz is one of
    the commonest surnames in the country. The tie then fell to `o.id`, which
    is arbitrary, so the household with the identical name could be listed
    below a near-miss in the list staff read to decide whether they are
    registering someone twice.

    `o.id` stays as the final tiebreak, so the order is still total and the
    parity check against the TypeScript has something stable to compare.
  */
  order by exact desc, score desc, o.id;
$$;

comment on function public.find_similar_owners is
  'Ranks households by first-and-last name similarity to a candidate. INVOKER rights, so owners_select decides what is visible. Returns ids and scores; the caller reads the rows through the ordinary column list.';

revoke all on function public.find_similar_owners(text, uuid, real) from public, anon;
grant execute on function public.find_similar_owners(text, uuid, real) to authenticated;

revoke all on function public.owner_match_name(text, text) from public, anon;
grant execute on function public.owner_match_name(text, text) to authenticated;
