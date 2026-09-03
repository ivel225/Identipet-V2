-- ---------------------------------------------------------------------------
-- Who may execute the SECURITY DEFINER helpers
-- ---------------------------------------------------------------------------
--
-- PostgreSQL grants `EXECUTE` on a new function to `PUBLIC`, and `anon` is a
-- member of PUBLIC. PostgREST publishes every function in the exposed schema
-- as `/rpc/<name>`. Put together, every SECURITY DEFINER helper written in
-- migrations 001 and 004 was callable, without any credential, by anybody who
-- could reach the API.
--
-- The RPCs added later (`get_household_location`, `households_in_bounds`,
-- `household_points_for_export`, `resolve_scan`, `record_scan_refusal`,
-- `capture_household_location`, `correct_vaccination`, `replace_nfc_tag`,
-- `apply_sync_operation`) each revoke themselves where they are defined. These
-- seven did not, because they were written as internal helpers for policies
-- rather than as endpoints — but PostgREST does not know the difference.
--
-- `can_view_exact_location` is the odd one of the seven: it is BOTH, called by
-- three policies and directly by the application, and it was missed precisely
-- because it sits beside two functions in migration 004 that do revoke
-- themselves. A rule now catches this rather than a reading of the file.
--
-- ## The one that matters
--
-- `record_audit` is SECURITY DEFINER precisely so it can write to a table with
-- no INSERT policy: `audit_events` is append-only and nothing a client reaches
-- may assert a row in it. Executable by `anon`, that reasoning inverts — an
-- unauthenticated request could write arbitrary entries into the trail,
-- choosing the action, the entity and the reason. An audit trail somebody
-- else can write to is not an audit trail.
--
-- The others are less severe and are closed for the same reason. Each answers
-- questions about the CALLER (`auth.uid()` is null for `anon`, so they return
-- nothing useful), but "returns nothing useful today" is a property of the
-- current bodies rather than a boundary, and reasoning about it again on every
-- future edit is the cost of leaving it open.
--
-- ## Why `authenticated` keeps them
--
-- Row Level Security policies evaluate function calls with the INVOKER's
-- privileges, and 46 policy expressions across migration 004 call these. A
-- blanket revoke without the grant back would make every policy raise instead
-- of decide, which fails closed but fails everything. `record_audit` is also
-- called directly over RPC by the application's audit path.
--
-- No policy anywhere targets `anon`, so it needs none of them.

revoke all on function public.current_profile() from public, anon;
grant execute on function public.current_profile() to authenticated;

revoke all on function public.is_active_staff() from public, anon;
grant execute on function public.is_active_staff() to authenticated;

revoke all on function public.has_role(public.user_role) from public, anon;
grant execute on function public.has_role(public.user_role) to authenticated;

revoke all on function public.has_capability(public.capability) from public, anon;
grant execute on function public.has_capability(public.capability) to authenticated;

revoke all on function public.location_scan_window() from public, anon;
grant execute on function public.location_scan_window() to authenticated;

/*
  Reachable by `anon`, it answered "may this caller see that household's exact
  point" for any owner id, to anybody. The answer for an unauthenticated caller
  is false — `auth.uid()` is null, so neither the capability branch nor the
  scan-window branch can hold — which makes the leak a confirmation that an
  owner id exists rather than a coordinate. Small, and still not something to
  leave open on the function guarding the most sensitive column in the schema.
*/
revoke all on function public.can_view_exact_location(uuid) from public, anon;
grant execute on function public.can_view_exact_location(uuid) to authenticated;

/*
  `record_audit` keeps its `authenticated` grant because the application calls
  it directly. That is not a way to forge somebody else's entry: the function
  stamps `actor_id` from `auth.uid()` and the role from that person's profile,
  neither of which a caller supplies.

  What a signed-in staff member CAN do with it is write an entry with an action
  and reason of their choosing, attributed to themselves. That is inherent to
  letting the application record its own work, and it is why the trail is
  append-only — a misleading entry can be added, and no entry can be removed.
*/
revoke all on function
  public.record_audit(text, text, uuid, text, jsonb, jsonb)
  from public, anon;
grant execute on function
  public.record_audit(text, text, uuid, text, jsonb, jsonb)
  to authenticated;
