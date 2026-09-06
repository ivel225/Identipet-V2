-- ===========================================================================
-- The shared rate limit store.
--
-- `check-rate-limit-parity.mjs` proves the two copies of the BUDGETS agree.
-- This proves the DECISION agrees: that `rate_limit_apply` is the same sliding
-- window as `SlidingWindowRateLimiter`, and departs from a naive counter in
-- the same four places, for the same reasons.
--
-- Those four are the whole reason this is not a counter and a timestamp:
--
--   * a REFUSED request is not counted, so a client politely obeying
--     Retry-After cannot lock itself out by its own compliance;
--   * at most one refusal is REPORTED per key per window, so a flood is
--     auditable without flooding the audit;
--   * retry_after_seconds rounds UP and is never below one, because a value
--     rounded down is still refused when the client obeys it;
--   * a cost larger than the whole limit waits a full window, rather than
--     reading an empty array and producing a null nobody can obey.
--
-- Every probe runs as `postgres` and calls `rate_limit_apply` directly. The two
-- entry points above it -- rate_limit_consume and rate_limit_signin -- decide
-- WHICH KEY a caller may spend, and that is an authorisation question the
-- policy matrix and the device API suite answer. This file is about the window.
--
-- Time is not slept for. `hits` is written directly where a test needs a window
-- part-elapsed, exactly as the TypeScript tests inject `now` rather than
-- waiting: a suite that sleeps for a minute to check a one-minute window is a
-- suite somebody eventually deletes.
--
-- Runs in one transaction and rolls back.
-- ===========================================================================

begin;

set local client_min_messages = warning;

create temporary table results (
  id       serial primary key,
  area     text not null,
  what     text not null,
  expected text not null,
  actual   text not null,
  passed   boolean generated always as (expected = actual) stored
) on commit drop;

/** Spend `n` requests against a key and return nothing. */
create or replace function pg_temp.spend(p_key text, p_bucket text, p_n integer)
returns void language plpgsql as $$
declare i integer;
begin
  for i in 1..p_n loop
    perform * from public.rate_limit_apply(p_key, p_bucket, 1, true);
  end loop;
end $$;

/** Whether one more request against a key would be allowed. */
create or replace function pg_temp.allowed(p_key text, p_bucket text, p_cost integer default 1)
returns boolean language sql as $$
  select a.allowed from public.rate_limit_apply(p_key, p_bucket, p_cost, true) a;
$$;

/** Attempt a statement and report whether the database accepted it. */
create or replace function pg_temp.accepted(p_sql text)
returns boolean language plpgsql as $$
begin
  execute p_sql;
  return true;
exception when others then
  return false;
end $$;

-- ---------------------------------------------------------------------------
-- The window itself
-- ---------------------------------------------------------------------------

-- Sixty is the scan budget. The sixtieth is allowed and the sixty-first is not.
select pg_temp.spend('k:under', 'scan', 59);
insert into results (area, what, expected, actual) values
  ('window', 'the last request inside the budget is allowed', 'true',
     pg_temp.allowed('k:under', 'scan')::text);

insert into results (area, what, expected, actual) values
  ('window', 'the first request past the budget is refused', 'false',
     pg_temp.allowed('k:under', 'scan')::text);

/*
  A refusal does not extend the window.

  Counting refused requests is the defect that turns a limit into a lockout: a
  client obeying Retry-After keeps pushing its own window forward and is never
  let back in. After ten further refusals the stored hit count must still be
  sixty, not seventy.
*/
select pg_temp.spend('k:under', 'scan', 10);
insert into results (area, what, expected, actual) values
  ('window', 'refused requests are not counted against the window', '60',
     (select array_length(hits, 1)::text from public.rate_limit_windows where key = 'k:under'));

/*
  The window SLIDES; it does not reset on a boundary.

  A fixed window hands a caller the full allowance twice by straddling the
  boundary -- 120 requests in the two seconds either side of the minute mark at
  a limit of 60. Half this key's hits are aged past the window, so exactly half
  the allowance comes back and no more.
*/
insert into public.rate_limit_windows (key, hits, reported_at, window_ms)
  select 'k:slide',
         array_agg(now() - interval '90 seconds') || array_agg(now()),
         null,
         60000
    from generate_series(1, 30);

insert into results (area, what, expected, actual) values
  ('window', 'hits older than the window are forgotten', '30',
     (select a.remaining::text from public.rate_limit_apply('k:slide', 'scan', 1, false) a));

-- ---------------------------------------------------------------------------
-- What a refused caller is told
-- ---------------------------------------------------------------------------

/*
  Rounded UP, and never below one.

  Rounded down, a client that obeys the number is refused again the moment it
  returns -- which reads to that client as the limiter being broken, and to a
  field worker as the register being down.
*/
insert into public.rate_limit_windows (key, hits, reported_at, window_ms)
  select 'k:round', array_agg(now() - interval '59.4 seconds'), null, 60000
    from generate_series(1, 60);

insert into results (area, what, expected, actual) values
  ('retry-after', 'a sub-second wait still says one second, never zero', '1',
     (select a.retry_after_seconds::text
        from public.rate_limit_apply('k:round', 'scan', 1, true) a));

/*
  A cost larger than the entire limit waits a FULL window.

  Reading the oldest hit out of an empty array produced a null retry-after --
  a header no client can obey. Nothing will expire to make room for a request
  this size, so a full window is the only honest answer.
*/
insert into results (area, what, expected, actual) values
  ('retry-after', 'a cost above the whole limit waits a full window, not null', '60',
     (select a.retry_after_seconds::text
        from public.rate_limit_apply('k:oversized', 'scan', 61, true) a));

insert into results (area, what, expected, actual) values
  ('retry-after', 'and is refused rather than admitted', 'false',
     (select a.allowed::text
        from public.rate_limit_apply('k:oversized2', 'scan', 61, true) a));

-- ---------------------------------------------------------------------------
-- Reporting a flood without flooding the audit
-- ---------------------------------------------------------------------------

/*
  One refusal reported per key per window.

  Recording every refusal hands the caller the exact outcome the limit exists
  to prevent: an audit trail too noisy to read. Recording none lets a rogue
  device hammer the register continuously and leave no trace, in a system whose
  whole purpose is to be auditable.
*/
select pg_temp.spend('k:flood', 'scan', 60);
insert into results (area, what, expected, actual) values
  ('reporting', 'the first refusal in a window is reported', 'true',
     (select a.is_first_refusal::text
        from public.rate_limit_apply('k:flood', 'scan', 1, true) a));

insert into results (area, what, expected, actual) values
  ('reporting', 'the second is not', 'false',
     (select a.is_first_refusal::text
        from public.rate_limit_apply('k:flood', 'scan', 1, true) a));

-- ---------------------------------------------------------------------------
-- peek, which is what keeps sign-in usable
-- ---------------------------------------------------------------------------

/*
  `peek` decides without recording ANYTHING, the refusal report included.

  Sign-in peeks before trying and spends only on failure. Charging every
  attempt means somebody signing in and out through a shift on a shared field
  phone exhausts their own allowance through entirely correct use, and is then
  locked out at a doorstep.
*/
insert into results (area, what, expected, actual) values
  ('peek', 'peeking at an untouched key allows', 'true',
     (select a.allowed::text from public.rate_limit_apply('k:peek', 'signin', 1, false) a));

insert into results (area, what, expected, actual) values
  ('peek', 'and records no hit while doing so', '0',
     (select coalesce(array_length(hits, 1), 0)::text
        from public.rate_limit_windows where key = 'k:peek'));

select pg_temp.spend('k:peek2', 'signin', 10);
insert into results (area, what, expected, actual) values
  ('peek', 'peeking at an exhausted key refuses', 'false',
     (select a.allowed::text from public.rate_limit_apply('k:peek2', 'signin', 1, false) a));

insert into results (area, what, expected, actual) values
  ('peek', 'a peeked refusal is not reported either', 'false',
     (select a.is_first_refusal::text
        from public.rate_limit_apply('k:peek2', 'signin', 1, false) a));

-- ---------------------------------------------------------------------------
-- Buckets do not leak into one another
-- ---------------------------------------------------------------------------

/*
  Exhausting one budget must not spend another's.

  The keys are namespaced by bucket precisely so that a device at its scan
  limit can still sync what it has already captured -- the queue draining is
  how the work gets off the phone, and refusing it because scanning was busy
  would lose nothing but would strand the day's captures on the device.
*/
select pg_temp.spend('scan:p1', 'scan', 60);
insert into results (area, what, expected, actual) values
  ('buckets', 'a spent scan budget leaves the sync budget alone', 'true',
     pg_temp.allowed('sync:p1', 'sync')::text);

insert into results (area, what, expected, actual) values
  ('buckets', 'an unknown bucket raises rather than allowing', 'false',
     pg_temp.accepted(
       $q$ select * from public.rate_limit_apply('k:typo', 'scna', 1, true) $q$)::text);

-- ---------------------------------------------------------------------------
-- Pruning, bounded and per-row
-- ---------------------------------------------------------------------------

/*
  A five-minute sign-in row must survive a sixty-second prune.

  Pruning by the window of whichever limiter happened to run last would drop it
  after a minute -- fail-open on the one budget standing between a guessable
  address and unlimited password guesses. Each row is judged against its own
  window, which is why `window_ms` is stored.
*/
insert into public.rate_limit_windows (key, hits, reported_at, window_ms)
  values ('signin:old', array[now() - interval '90 seconds'], null, 300000),
         ('scan:old',   array[now() - interval '90 seconds'], null, 60000);

select public.rate_limit_prune(now());

insert into results (area, what, expected, actual) values
  ('pruning', 'an elapsed scan window is dropped', '0',
     (select count(*)::text from public.rate_limit_windows where key = 'scan:old')),
  ('pruning', 'a sign-in window still inside its own five minutes is kept', '1',
     (select count(*)::text from public.rate_limit_windows where key = 'signin:old'));

/*
  A reported refusal keeps the row alive until the report has aged out too.

  Dropping the row the moment its hits expire would forget `reported_at`, and
  the next refusal would be reported as the first one again -- turning the
  one-row-per-window promise into one row per window per prune.
*/
insert into public.rate_limit_windows (key, hits, reported_at, window_ms)
  values ('scan:reported', '{}', now(), 60000);

select public.rate_limit_prune(now());

insert into results (area, what, expected, actual) values
  ('pruning', 'a recent refusal report is not pruned away', '1',
     (select count(*)::text from public.rate_limit_windows where key = 'scan:reported'));

-- ---------------------------------------------------------------------------
-- The table is unreachable except through the functions
-- ---------------------------------------------------------------------------

/*
  RLS with no policy, and the grants revoked.

  Reading this table would say which addresses somebody has tried to sign in
  as, which in an office of four people with predictable addresses is a
  disclosure in its own right.
*/
insert into results (area, what, expected, actual) values
  ('closed', 'row level security is on', 'true',
     (select relrowsecurity::text from pg_class where oid = 'public.rate_limit_windows'::regclass)),
  ('closed', 'no policy grants anybody anything', '0',
     (select count(*)::text from pg_policies
       where schemaname = 'public' and tablename = 'rate_limit_windows')),
  ('closed', 'authenticated holds no privilege on the table', '0',
     (select count(*)::text from information_schema.role_table_grants
       where table_schema = 'public' and table_name = 'rate_limit_windows'
         and grantee in ('authenticated', 'anon'))),
  ('closed', 'anon cannot execute rate_limit_consume', 'false',
     has_function_privilege('anon', 'public.rate_limit_consume(text, integer, boolean)', 'execute')::text),
  ('closed', 'anon CAN execute rate_limit_signin, which is the point', 'true',
     has_function_privilege('anon', 'public.rate_limit_signin(text, boolean)', 'execute')::text),
  ('closed', 'anon cannot execute rate_limit_apply directly', 'false',
     has_function_privilege('anon', 'public.rate_limit_apply(text, text, integer, boolean)', 'execute')::text),
  ('closed', 'authenticated cannot execute rate_limit_apply directly', 'false',
     has_function_privilege('authenticated', 'public.rate_limit_apply(text, text, integer, boolean)', 'execute')::text);

/*
  The sign-in entry point takes a DIGEST, and checks it.

  Without the shape check the table becomes a list of every address anybody has
  tried, which is the disclosure the digest exists to avoid -- and a caller
  could simply pass one.
*/
insert into results (area, what, expected, actual) values
  ('closed', 'a raw address is refused by rate_limit_signin', 'false',
     pg_temp.accepted(
       $q$ select * from public.rate_limit_signin('ana.reyes@cdo.local', true) $q$)::text),
  ('closed', 'a sha-256 digest is accepted', 'true',
     pg_temp.accepted(
       $q$ select * from public.rate_limit_signin(repeat('a', 64), true) $q$)::text);

/*
  A session cannot reach the sign-in namespace.

  If it could, a signed-in member of staff could spend a colleague's lockout
  budget and hold them out of the register for five minutes at a time.
*/
insert into results (area, what, expected, actual) values
  ('closed', 'the signin bucket is refused to rate_limit_consume', 'false',
     pg_temp.accepted(
       $q$ select * from public.rate_limit_consume('signin', 1, true) $q$)::text);

-- ---------------------------------------------------------------------------
-- Report
-- ---------------------------------------------------------------------------

select area, what, expected, actual, passed from results order by id;

select
  count(*) filter (where passed)     as passed,
  count(*) filter (where not passed) as failed,
  count(*)                           as total
from results;

do $$
declare
  n_total  int;
  n_failed int;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;

  if n_total < 20 then
    raise exception 'only % probes ran; the rate limit suite is not being exercised', n_total;
  end if;

  if n_failed > 0 then
    raise exception '% of % rate limit probes FAILED — see the table above', n_failed, n_total;
  end if;

  raise notice 'All % rate limit probes hold.', n_total;
end $$;

rollback;
