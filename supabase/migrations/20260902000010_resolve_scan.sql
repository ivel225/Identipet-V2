-- ---------------------------------------------------------------------------
-- Resolving a tag, in the database
-- ---------------------------------------------------------------------------
--
-- `scan_events` has no INSERT policy, and migration 004 says why in one line:
-- scans are written by the resolver, not by clients. This is that resolver.
-- Until it existed, the application inserted the row itself and PostgreSQL
-- silently refused every one — no error the caller looked at, no telemetry, and
-- no scan history for the entitlement below to stand on.
--
-- ## Why an INSERT policy would have been the wrong fix
--
-- It is the obvious one, and it opens a hole straight through the privacy
-- design.
--
-- Field personnel do not hold `view_exact_location`. They earn it, per
-- household and for an hour, by successfully scanning one of that household's
-- animals — `can_view_exact_location` decides that by looking for a recent
-- `known` scan_event naming a pet of that household.
--
-- The application's client talks to PostgREST as the signed-in user. There is
-- no way for a policy to tell "our own route recording a scan it just
-- performed" from "a device posting to /rest/v1/scan_events directly", because
-- they arrive with the same credential. So an INSERT policy permissive enough
-- for the resolver is permissive enough for a phone to write itself a `known`
-- scan naming any pet in the register — and thereby hand itself that
-- household's exact address. One forged row, any door in the city.
--
-- The row therefore has to be written by something that DETERMINED the outcome
-- rather than being told it. This function takes a token digest and nothing
-- else: it decides `known`, `inactive` or `unknown` from what it finds, and
-- the `pet_id` it records is the one the tag actually points at. A caller
-- cannot assert an outcome, only present a token.
--
-- ## Why it takes a digest and not the token
--
-- The plaintext exists on the physical tag and nowhere else. Hashing happens
-- in the application, so the token never reaches the database, is never in a
-- query log, and a database that leaks cannot be used to forge a tag — that
-- would mean inverting SHA-256.

create or replace function public.resolve_scan(p_token_hash text)
returns table (result public.scan_result, pet_id uuid)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_tag_status public.tag_status;
  v_pet_id     uuid;
  v_result     public.scan_result;
  v_row_pet    uuid;
begin
  /*
    Deactivated staff resolve nothing, and the attempt is recorded.

    A credential that still works for somebody who has been deactivated is the
    case worth logging, not the case worth quietly ignoring.
  */
  if not public.is_active_staff() then
    insert into public.scan_events (pet_id, actor_id, result, source)
    values (null, auth.uid(), 'unauthorized', 'online');
    return query select 'unauthorized'::public.scan_result, null::uuid;
    return;
  end if;

  select t.status, t.pet_id into v_tag_status, v_pet_id
    from public.nfc_tags t
   where t.token_hash = p_token_hash;

  if not found then
    -- No such tag. Recorded, because repeated unknowns from one device is
    -- exactly what a stack of cloned or counterfeit tags looks like from here.
    v_result := 'unknown';
    v_row_pet := null;

  elsif v_tag_status <> 'active' then
    -- Issued, revoked or replaced. The animal is named because staff holding a
    -- retired tag need to know which record it belonged to.
    v_result := 'inactive';
    v_row_pet := v_pet_id;

  elsif not exists (
    select 1 from public.pets p where p.id = v_pet_id and p.archived_at is null
  ) then
    /*
      An active tag on an archived animal reads as UNKNOWN, not as inactive,
      and the distinction is deliberate: `inactive` names a pet, and naming an
      archived animal would disclose that a record which has been withdrawn
      still exists.
    */
    v_result := 'unknown';
    v_row_pet := null;

  else
    v_result := 'known';
    v_row_pet := v_pet_id;
  end if;

  insert into public.scan_events (pet_id, actor_id, result, source)
  values (v_row_pet, auth.uid(), v_result, 'online');

  return query select v_result, v_row_pet;
end;
$fn$;

comment on function public.resolve_scan is
  'Resolves a tag digest and records the scan. The only writer of scan_events.';

/*
  Refusals that never reached a lookup.

  A malformed payload and a rate-limited caller are decided before any tag is
  consulted, so they cannot come out of `resolve_scan` — but they are worth
  recording for the same reason the unknowns are: a device producing a stream
  of them is a device worth looking at.

  The parameter is CONSTRAINED to the two outcomes that carry no pet, and the
  row is written with `pet_id` null unconditionally. That is what keeps this
  function harmless: it cannot be used to manufacture the `known` scan that
  `can_view_exact_location` looks for, whatever a caller passes.
*/
create or replace function public.record_scan_refusal(p_result public.scan_result)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
begin
  if p_result not in ('malformed', 'rate_limited') then
    raise exception 'record_scan_refusal accepts only malformed or rate_limited'
      using errcode = 'invalid_parameter_value';
  end if;

  insert into public.scan_events (pet_id, actor_id, result, source)
  values (null, auth.uid(), p_result, 'online');
end;
$fn$;

comment on function public.record_scan_refusal is
  'Records a scan refused before any lookup. Cannot write a pet-bearing row.';

revoke all on function public.resolve_scan(text) from public, anon;
grant execute on function public.resolve_scan(text) to authenticated;

revoke all on function public.record_scan_refusal(public.scan_result) from public, anon;
grant execute on function public.record_scan_refusal(public.scan_result) to authenticated;
