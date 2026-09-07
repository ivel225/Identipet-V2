-- ---------------------------------------------------------------------------
-- A permission change and its audit entry commit together
-- ---------------------------------------------------------------------------
--
-- Deployment checklist item 22, for the writes where a missing audit entry
-- costs the most: the four that change what somebody is allowed to do. An
-- unaudited permission change is the worst case an audit trail exists to
-- catch -- somebody gains an ability and nothing says who gave it to them.
--
-- ## Why a trigger cannot do this
--
-- The obvious shape is an AFTER trigger building the entry from OLD and NEW.
-- It cannot work, and the reason is worth recording so nobody spends an
-- afternoon rediscovering it:
--
--   * the entry carries a REASON typed by a person and an ACTION name finer
--     than "an update happened" (`user.activated` versus `user.deactivated`),
--     neither of which a trigger can see;
--   * the usual answer is a transaction-local setting the trigger reads back,
--     and the application writes through PostgREST, where each table write is
--     its own transaction with no way to run a `SET` in front of it.
--
-- So the write has to move into a function. There is no shortcut; that is the
-- whole cost of this item.
--
-- ## The snapshots are PASSED IN, not rebuilt here
--
-- The first attempt at this built `before_data` and `after_data` in SQL from
-- the columns. That was wrong for the reason this project keeps rediscovering:
-- the shape of those snapshots is a convention owned by TypeScript --
-- `toSnapshots` turns a `changes` array into two objects keyed by field name,
-- with values already stringified and `expiresAt` falling back to "no expiry"
-- -- and rebuilding it in SQL makes one rule with two spellings. The one that
-- drifts is then the audit trail, silently, in the direction of looking fine.
--
-- It also invented action names. The column is `text` rather than an enum, so
-- `user.capability_changed` and `user.reactivated` were accepted without
-- complaint and would have rendered as nothing the audit screen knows.
--
-- So the caller passes the action, the reason and both snapshots, exactly as it
-- passes them to `record_audit` today, and these functions only guarantee that
-- the write and the entry land together.
--
-- ## SECURITY INVOKER, deliberately
--
-- `profiles_update` and the grants policies still decide whether this caller
-- may make the change. A definer function would let anyone who can call it
-- edit anybody's role, which is exactly the authorisation those policies hold.
-- `record_audit` is the definer half and takes the actor from `auth.uid()`, so
-- a caller cannot attribute a change to somebody else.

/**
 * Change a staff member's role, and record it, in one transaction.
 *
 * Returns the updated profile in the shape the application already reads, and
 * no rows when nothing matched -- which the caller reports as `not_found`,
 * exactly as the PostgREST version did.
 */
create or replace function public.set_profile_role_audited(
  p_profile uuid,
  p_role public.user_role,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns table (
  id uuid,
  display_name text,
  role public.user_role,
  active boolean,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  update public.profiles p set role = p_role where p.id = p_profile;

  /*
    NOT FOUND covers both "no such profile" and "this caller may not change
    it" -- RLS decided the second, and the audit entry must not claim a change
    that did not happen.
  */
  if not found then
    return;
  end if;

  perform public.record_audit(p_action, 'profiles', p_profile, p_reason, p_before, p_after);

  return query
    select p.id, p.display_name, p.role, p.active, p.created_at
      from public.profiles p
     where p.id = p_profile;
end;
$fn$;

comment on function public.set_profile_role_audited is
  'Changes a role and writes its audit entry in one transaction. INVOKER rights, so profiles_update decides.';

revoke all on function public.set_profile_role_audited(uuid, public.user_role, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.set_profile_role_audited(uuid, public.user_role, text, text, jsonb, jsonb)
  to authenticated;

/**
 * Activate or deactivate an account, and record it, in one transaction.
 *
 * `deactivated_at` moves with `active`, because `profiles_deactivation_coherent`
 * refuses any other combination -- an inactive account with no record of when,
 * or an active one still carrying a deactivation date.
 */
create or replace function public.set_profile_active_audited(
  p_profile uuid,
  p_active boolean,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns table (
  id uuid,
  display_name text,
  role public.user_role,
  active boolean,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  update public.profiles p
     set active = p_active,
         deactivated_at = case when p_active then null else now() end
   where p.id = p_profile;

  if not found then
    return;
  end if;

  perform public.record_audit(p_action, 'profiles', p_profile, p_reason, p_before, p_after);

  return query
    select p.id, p.display_name, p.role, p.active, p.created_at
      from public.profiles p
     where p.id = p_profile;
end;
$fn$;

comment on function public.set_profile_active_audited is
  'Activates or deactivates an account and writes its audit entry in one transaction.';

revoke all on function public.set_profile_active_audited(uuid, boolean, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.set_profile_active_audited(uuid, boolean, text, text, jsonb, jsonb)
  to authenticated;

/**
 * Grant or withhold one capability exception, and record it, in one
 * transaction.
 *
 * Upserts onto the UNIQUE pair from migration 001, so a second grant REPLACES
 * the first rather than stacking -- two rows for one person and capability
 * would make "why can this person not do X" unanswerable.
 *
 * The audit entry is filed against the PROFILE, not the grant row, because
 * that is what the existing entries do and what the audit screen links to. A
 * grant id would point at a row that a later removal deletes.
 */
create or replace function public.upsert_capability_grant_audited(
  p_profile uuid,
  p_capability public.capability,
  p_granted boolean,
  p_expires_at timestamptz,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
begin
  insert into public.profile_capability_grants
    (profile_id, capability, granted, expires_at, reason)
  values (p_profile, p_capability, p_granted, p_expires_at, p_reason)
  on conflict (profile_id, capability) do update
    set granted = excluded.granted,
        expires_at = excluded.expires_at,
        reason = excluded.reason
  returning id into v_id;

  perform public.record_audit(
    p_action, 'profile_capability_grants', p_profile, p_reason, p_before, p_after
  );

  return v_id;
end;
$fn$;

comment on function public.upsert_capability_grant_audited is
  'Writes one capability exception and its audit entry in one transaction.';

revoke all on function public.upsert_capability_grant_audited(
  uuid, public.capability, boolean, timestamptz, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.upsert_capability_grant_audited(
  uuid, public.capability, boolean, timestamptz, text, text, jsonb, jsonb) to authenticated;

/**
 * Remove one capability exception, and record it, in one transaction.
 *
 * BOTH action names are passed and this function picks between them, because
 * the right one depends on what was removed -- taking away a grant is a
 * revocation, taking away a withholding is a restoration -- and that is only
 * known while deleting the row. Passing a single name would force the caller
 * to read the row first, which puts a gap between the read and the delete in
 * which the flag can change, and the entry would then name the wrong
 * direction. A rare wrong answer in an audit trail is worse than a common one,
 * because nobody is looking for it.
 *
 * Returns the removed row's `granted` flag, or NULL when there was nothing to
 * remove -- which the caller reports rather than treating as success, since
 * "the exception is gone" and "there was never an exception" are different
 * answers to an administrator looking at a permission they expected to change.
 */
create or replace function public.remove_capability_grant_audited(
  p_profile uuid,
  p_capability public.capability,
  p_action_if_granted text,
  p_action_if_withheld text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
declare
  v_granted boolean;
begin
  delete from public.profile_capability_grants g
   where g.profile_id = p_profile
     and g.capability = p_capability
  returning g.granted into v_granted;

  if v_granted is null then
    return null;
  end if;

  perform public.record_audit(
    case when v_granted then p_action_if_granted else p_action_if_withheld end,
    'profile_capability_grants', p_profile, p_reason, p_before, p_after
  );

  return v_granted;
end;
$fn$;

comment on function public.remove_capability_grant_audited is
  'Removes one capability exception and writes its audit entry in one transaction.';

revoke all on function public.remove_capability_grant_audited(
  uuid, public.capability, text, text, text, jsonb, jsonb) from public, anon;
grant execute on function public.remove_capability_grant_audited(
  uuid, public.capability, text, text, text, jsonb, jsonb) to authenticated;
