-- ---------------------------------------------------------------------------
-- Rate limit windows, shared across instances
-- ---------------------------------------------------------------------------
--
-- Deployment checklist item 14. Five limiters held their windows in process
-- memory, which is honest for a single-instance pilot and wrong beyond it:
-- each instance grants its own full allowance, so the effective limit is
-- multiplied by the instance count, and a restart forgets every window.
--
-- Sign-in is where that matters most. It is the only thing standing between a
-- guessable address and unlimited password attempts, and the office is four
-- people with addresses of the form firstname.lastname@cdo.local.
--
-- ONLY THE STORAGE MOVES. The decision is the same sliding window: refusing
-- without counting the refusal, reporting one refusal per key per window. That
-- sameness is not a hope -- check-rate-limit-parity.mjs compares the budgets
-- here against the constants in @identipet/domain, and supabase/tests
-- /rate-limit.sql runs the same scenarios the TypeScript unit tests run.
--
-- ## Why the budgets live HERE and are not passed in
--
-- The obvious shape is rate_limit_check(key, limit, window_ms). It is a
-- bypass: any caller may then ask for a limit of one million against their own
-- key and never be refused. A limit the limited party chooses is not a limit.
-- So the bucket NAME is the only thing that crosses the boundary, and the
-- numbers are looked up on this side.
--
-- ## Why the key is derived here too
--
-- The same reason, one step further. If the caller passed the key, any
-- signed-in staff member could spend a COLLEAGUE'S scan budget by naming their
-- profile id -- ids that are on screen in user management. rate_limit_consume
-- derives the key from auth.uid() and refuses to run without one, so a caller
-- can only ever spend their own.
--
-- Sign-in cannot work that way: there is no session yet, by definition. It gets
-- its own entry point, callable by anon, which can only ever write keys in the
-- signin: namespace -- so an anonymous caller cannot reach a profile's budget
-- through it. Within that namespace one address's failures do consume that
-- address's allowance, which is inherent to limiting by address and is the same
-- exposure the in-memory version always had.

create table if not exists public.rate_limit_windows (
  key text primary key,
  -- The timestamps still inside the window, ascending.
  --
  -- An array rather than a row per hit, so one key is one row and one lock. A
  -- fixed counter would reset on a boundary and hand a caller the full
  -- allowance twice by straddling it; keeping the timestamps is what makes the
  -- window slide, exactly as the in-memory version does.
  hits timestamptz[] not null default '{}',
  -- When a refusal was last REPORTED for this key. Null for never.
  reported_at timestamptz,
  -- The window this row was written under, in milliseconds.
  --
  -- Stored so pruning can use each row's OWN window. Pruning by the window of
  -- whichever limiter happened to run would drop a five-minute sign-in row
  -- after sixty seconds -- fail-open on the one budget that most needs to hold.
  window_ms bigint not null
);

comment on table public.rate_limit_windows is
  'Sliding-window rate limit state, shared across application instances. Never read directly; see rate_limit_consume.';

-- Unreachable except through the functions below.
--
-- RLS is enabled with NO policies, which denies everything to every role, and
-- the grants are revoked as well. The table holds one thing worth having -- the
-- sign-in key namespace -- and reading it would say which addresses have been
-- tried. The functions are SECURITY DEFINER and are the only way in.
alter table public.rate_limit_windows enable row level security;
revoke all on table public.rate_limit_windows from public, anon, authenticated;

-- The budget for a bucket. The mirror of the constants in @identipet/domain.
--
-- IMMUTABLE and taking nothing but the name, so it is a table of numbers rather
-- than anything that could vary per caller. check-rate-limit-parity fails the
-- build if these stop matching the TypeScript.
create or replace function public.rate_limit_budget(p_bucket text)
returns table (max_hits integer, window_ms bigint)
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select b.max_hits, b.window_ms
    from (values
      -- Far above human use, far below a script's. A person scanning collars
      -- works at roughly one tag every three to five seconds.
      ('scan',       60,  60000::bigint),
      -- Counted in OPERATIONS, not requests: what is limited is records
      -- created, and a per-request limit would let a batch of fifty through
      -- for the price of one.
      ('sync',       300, 60000::bigint),
      -- Five minutes, because this one is spent by FAILURES rather than by
      -- attempts, and it is the only thing between a guessable address and
      -- unlimited password guesses.
      ('signin',     10,  300000::bigint),
      -- Mints payloads, so an unbounded caller burns the physical stock the
      -- office bought, and a written collar cannot be un-issued.
      ('tag_issue',  30,  60000::bigint),
      -- Returns owner names. The register's front door.
      ('pet_search', 60,  60000::bigint)
    ) as b(bucket, max_hits, window_ms)
   where b.bucket = p_bucket;
$fn$;

comment on function public.rate_limit_budget is
  'Requests permitted per window for each rate-limited bucket. Mirrors @identipet/domain; kept honest by check-rate-limit-parity.';

revoke all on function public.rate_limit_budget(text) from public, anon, authenticated;

-- Drop windows that have entirely elapsed.
--
-- Without this the table grows without bound, and one of these keys is
-- attacker-chosen: the sign-in namespace is keyed by whatever address somebody
-- types. That is a memory leak with a remote trigger, which is exactly what
-- maxKeys guards against in the in-memory version.
--
-- BOUNDED, and pruned by each row's OWN window. An unbounded DELETE on every
-- request would put the cost of a flood onto every legitimate caller; a prune
-- using the CALLER'S window would drop a five-minute sign-in row after sixty
-- seconds, which is fail-open on the budget that most needs to hold.
create or replace function public.rate_limit_prune(p_now timestamptz, p_max_rows integer default 50)
returns integer
language sql
security definer
set search_path = public, pg_temp
as $fn$
  with stale as (
    select w.key
      from public.rate_limit_windows w
     where coalesce(w.hits[array_length(w.hits, 1)], '-infinity'::timestamptz)
             <= p_now - make_interval(secs => w.window_ms / 1000.0)
       and coalesce(w.reported_at, '-infinity'::timestamptz)
             <= p_now - make_interval(secs => w.window_ms / 1000.0)
     limit p_max_rows
  ), gone as (
    delete from public.rate_limit_windows w
     using stale s
     where w.key = s.key
    returning 1
  )
  select coalesce(count(*), 0)::integer from gone;
$fn$;

comment on function public.rate_limit_prune is
  'Bounded removal of fully-elapsed rate limit windows, each judged against its own window length.';

revoke all on function public.rate_limit_prune(timestamptz, integer) from public, anon, authenticated;

-- Apply one request against a key's window and answer whether it may proceed.
--
-- A direct translation of SlidingWindowRateLimiter, and the departures from a
-- naive implementation are the same ones, for the same reasons:
--
--   * a REFUSED request is not counted, so a client politely obeying
--     Retry-After cannot lock itself out by its own compliance;
--   * at most one refusal is REPORTED per key per window, so a flood is
--     auditable without flooding the audit;
--   * retry_after_seconds rounds UP and is never below one, because a value
--     rounded down is still refused when the client obeys it, which reads to
--     that client as the limiter being broken;
--   * a cost larger than the whole limit waits a full window rather than
--     reading an empty array and producing a null nobody can obey.
--
-- p_spend false is peek: it decides without recording, the refusal report
-- included. Sign-in peeks before trying and spends only on failure, so that
-- signing in and out through a shift on a shared field phone cannot exhaust
-- somebody's own allowance and lock them out at a doorstep.
create or replace function public.rate_limit_apply(
  p_key text,
  p_bucket text,
  p_cost integer,
  p_spend boolean
)
returns table (
  allowed boolean,
  retry_after_seconds integer,
  remaining integer,
  is_first_refusal boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_max      integer;
  v_window   bigint;
  v_now      timestamptz := clock_timestamp();
  v_cutoff   timestamptz;
  v_hits     timestamptz[];
  v_reported timestamptz;
  v_count    integer;
  v_wait_ms  double precision;
  v_first    boolean;
begin
  select b.max_hits, b.window_ms into v_max, v_window
    from public.rate_limit_budget(p_bucket) b;

  if v_max is null then
    -- An unknown bucket must not sail through unlimited. A typo in a bucket
    -- name would be a limiter silently switched off, which is exactly the
    -- failure this whole item exists to prevent.
    raise exception 'unknown rate limit bucket: %', p_bucket;
  end if;

  if p_cost < 1 then
    raise exception 'rate limit cost must be at least 1';
  end if;

  v_cutoff := v_now - make_interval(secs => v_window / 1000.0);

  insert into public.rate_limit_windows (key, hits, reported_at, window_ms)
    values (p_key, '{}', null, v_window)
    on conflict (key) do nothing;

  -- FOR UPDATE, and this is the whole reason a shared store is harder than a
  -- Map. Two instances reading the same window, deciding, and writing back
  -- would each grant the full allowance -- the very defect being fixed, moved
  -- from process memory into the database. The row lock makes read-decide-write
  -- one step per key, and keys do not contend with each other.
  select w.hits, w.reported_at into v_hits, v_reported
    from public.rate_limit_windows w
   where w.key = p_key
     for update;

  select coalesce(array_agg(t order by t), '{}')
    into v_hits
    from unnest(v_hits) as t
   where t > v_cutoff;

  v_count := coalesce(array_length(v_hits, 1), 0);

  if v_count + p_cost > v_max then
    if v_count = 0 then
      -- A cost larger than the entire limit, refused against an empty window.
      -- Nothing will expire to make room, so a full window is the only honest
      -- answer.
      v_wait_ms := v_window;
    else
      v_wait_ms := extract(epoch from (
        v_hits[1] + make_interval(secs => v_window / 1000.0) - v_now
      )) * 1000;
    end if;

    if p_spend then
      v_first := v_reported is null
        or extract(epoch from (v_now - v_reported)) * 1000 >= v_window;

      update public.rate_limit_windows w
         set hits        = v_hits,
             reported_at = case when v_first then v_now else v_reported end,
             window_ms   = v_window
       where w.key = p_key;
    else
      -- peek records nothing, the refusal report included. A caller wanting
      -- that recorded spends on the failure path, which is where the decision
      -- to spend is actually made.
      v_first := false;
    end if;

    return query
      select false,
             greatest(1, ceil(v_wait_ms / 1000.0)::integer),
             0,
             coalesce(v_first, false);
    return;
  end if;

  if p_spend then
    v_hits := v_hits || array_fill(v_now, array[p_cost]);
    v_count := v_count + p_cost;

    update public.rate_limit_windows w
       set hits      = v_hits,
           window_ms = v_window
     where w.key = p_key;

    perform public.rate_limit_prune(v_now);
  end if;

  return query select true, 0, v_max - v_count, false;
end;
$fn$;

comment on function public.rate_limit_apply is
  'Sliding-window decision for one key. SECURITY DEFINER: the windows table is unreachable otherwise.';

revoke all on function public.rate_limit_apply(text, text, integer, boolean)
  from public, anon, authenticated;

-- Spend (or peek at) the CALLER'S OWN budget for a bucket.
--
-- The key is derived from auth.uid() and cannot be supplied. Without that, any
-- signed-in staff member could exhaust a colleague's scan budget by naming
-- their profile id -- ids that appear on screen in user management.
--
-- Refuses outright without a session rather than falling back to a shared
-- anonymous key, because a shared key is one caller able to deny the service to
-- everybody, which converts an abuse problem into an outage.
create or replace function public.rate_limit_consume(
  p_bucket text,
  p_cost integer default 1,
  p_spend boolean default true
)
returns table (
  allowed boolean,
  retry_after_seconds integer,
  remaining integer,
  is_first_refusal boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'rate_limit_consume requires a session';
  end if;

  if p_bucket = 'signin' then
    -- The sign-in namespace belongs to rate_limit_signin, which keys by an
    -- address digest. Letting a session reach it would let a signed-in caller
    -- spend an address's lockout budget.
    raise exception 'the signin bucket is not reachable from a session';
  end if;

  return query
    select * from public.rate_limit_apply(
      p_bucket || ':' || v_uid::text, p_bucket, p_cost, p_spend
    );
end;
$fn$;

comment on function public.rate_limit_consume is
  'Rate limit the signed-in caller against a named bucket. The key is auth.uid(); it cannot be supplied.';

revoke all on function public.rate_limit_consume(text, integer, boolean) from public, anon;
grant execute on function public.rate_limit_consume(text, integer, boolean) to authenticated;

-- The sign-in budget, keyed by a digest of the address.
--
-- Callable by anon, because at sign-in there is no session by definition --
-- and confined to the signin: namespace, so an anonymous caller cannot reach a
-- profile's budget through it.
--
-- A DIGEST rather than the address. This table would otherwise become a list of
-- every address anybody has tried to sign in as, which is a disclosure in its
-- own right in an office of four people with predictable addresses. The
-- application hashes; this only checks the shape, so a caller cannot smuggle an
-- address in.
create or replace function public.rate_limit_signin(
  p_subject_digest text,
  p_spend boolean default true
)
returns table (
  allowed boolean,
  retry_after_seconds integer,
  remaining integer,
  is_first_refusal boolean
)
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if p_subject_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'sign-in subject must be a sha-256 hex digest';
  end if;

  return query
    select * from public.rate_limit_apply(
      'signin:' || p_subject_digest, 'signin', 1, p_spend
    );
end;
$fn$;

comment on function public.rate_limit_signin is
  'Sign-in attempt budget, keyed by a SHA-256 digest of the address. Never stores the address itself.';

revoke all on function public.rate_limit_signin(text, boolean) from public;
grant execute on function public.rate_limit_signin(text, boolean) to anon, authenticated;
