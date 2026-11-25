create or replace function public.rate_limit_budget(p_bucket text)
returns table (max_hits integer, window_ms bigint)
language sql
immutable
set search_path = public, pg_temp
as $fn$
  select b.max_hits, b.window_ms
    from (values
      ('scan',          60,  60000::bigint),
      ('sync',          300, 60000::bigint),
      ('signin',        10,  300000::bigint),
      ('tag_issue',     30,  60000::bigint),
      ('pet_search',    60,  60000::bigint),
      ('sync_logs',     60,  60000::bigint),
      -- Database-only backstop for direct scans; see above.
      ('scan_backstop', 120, 60000::bigint)
    ) as b(bucket, max_hits, window_ms)
   where b.bucket = p_bucket;
$fn$;
