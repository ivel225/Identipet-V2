-- ===========================================================================
-- Narrow what `authenticated` may do at all, to what its policies allow.
-- ===========================================================================
--
-- Supabase grants `authenticated` the full set of table privileges — SELECT,
-- INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER — on every table in
-- `public`. Migration 032 stopped that happening to FUTURE tables. The tables
-- that already existed kept the broad grant, and Row Level Security has been
-- the only thing standing between a signed-in account and the data.
--
-- RLS is doing that job: fourteen tables, policies on every one, 49 live
-- probes. This is not a fix for a hole. It is the second lock.
--
-- ## What it changes, and why each one is safe
--
-- Nothing below removes a privilege that any policy permits. A grant for a
-- command with no policy is dead weight — the policy refuses the command
-- whatever the grant says — so revoking it cannot break a path that works
-- today. The audit here was the policy catalogue itself (`pg_policies`),
-- not a reading of the application.
--
--   * TRUNCATE, everywhere. This is the one that matters: **RLS does not
--     apply to TRUNCATE.** Policies govern SELECT, INSERT, UPDATE and DELETE;
--     a truncate empties the table regardless of how correct they are. No
--     policy can close it and nothing in this application issues one.
--   * REFERENCES and TRIGGER, everywhere. Schema privileges an application
--     role has no use for; they belong to whoever writes migrations.
--   * INSERT, UPDATE and DELETE on the tables whose only policy is SELECT:
--     `audit_events`, `scan_events` and `role_default_capabilities`. Their
--     rows are written by SECURITY DEFINER functions — `record_audit`,
--     `resolve_scan` — which is why there is no write policy to match.
--     `audit_events` in particular becomes append-only at the privilege
--     level rather than by policy alone, which is what the brief asks of a
--     trail somebody may later have to rely on.
--   * UPDATE and DELETE on `sync_operations`, which a device inserts into and
--     nothing amends.
--   * DELETE on `owners`, `pets` and `profiles`. This register archives; it
--     does not delete. None of the three has a DELETE policy, so the grant
--     described an operation that was already impossible.
--
-- Left exactly as they were: every table with an `ALL` policy — `barangays`,
-- `nfc_tags`, `vaccination_records`, `vaccine_catalog`,
-- `profile_capability_grants`, `trusted_devices`. Those policies do permit
-- deletes for the right capability, and narrowing them is a behaviour change
-- rather than a hardening.
--
-- `owners` keeps its missing SELECT grant, which is deliberate and older than
-- this migration: household coordinates are read through entitlement-checked
-- functions, never by selecting the table.
--
-- `scripts/check-grants.mjs` asserts this stays true, so it cannot drift back
-- the next time somebody adds a table and copies an old grant.

-- ---------------------------------------------------------------------------
-- The privileges no application role has any use for.
-- ---------------------------------------------------------------------------
do $$
declare
  v_table text;
begin
  for v_table in
    select tablename from pg_tables where schemaname = 'public'
  loop
    execute format('revoke truncate, references, trigger on public.%I from authenticated', v_table);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Writes with no policy to permit them.
-- ---------------------------------------------------------------------------

-- Written only by `record_audit`, and never amended by anybody.
revoke insert, update, delete on public.audit_events from authenticated;

-- Written only by the scan resolver, for the same reason.
revoke insert, update, delete on public.scan_events from authenticated;

-- A lookup table. Changing it is a migration, not a runtime act.
revoke insert, update, delete on public.role_default_capabilities from authenticated;

-- A device appends to its ledger; nothing edits or removes an entry.
revoke update, delete on public.sync_operations from authenticated;

-- ---------------------------------------------------------------------------
-- Deletes on a register that archives instead.
-- ---------------------------------------------------------------------------
revoke delete on public.owners from authenticated;
revoke delete on public.pets from authenticated;
revoke delete on public.profiles from authenticated;
