-- ============================================================================
-- IdentiPet — Migration 004
-- Row Level Security on every exposed table.
--
-- Design rules enforced here:
--   * RLS is enabled on EVERY table in `public`. Nothing is reachable by the
--     anonymous role. Hiding a UI control is not authorization.
--   * Exact household coordinates need column-level protection, not just RLS.
--     RLS filters ROWS; it cannot hide a COLUMN. So SELECT on the sensitive
--     columns is revoked outright and the value is reachable only through a
--     SECURITY DEFINER function that re-checks entitlement per call.
--   * Field Personnel reach an exact location only via a recent valid scan of
--     that owner's pet — an operational justification, time-boxed, not a role.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Baseline: the anonymous role gets nothing at all.
-- ---------------------------------------------------------------------------

revoke all on all tables    in schema public from anon;
revoke all on all sequences in schema public from anon;
revoke all on all functions in schema public from anon;

alter default privileges in schema public revoke all on tables    from anon;
alter default privileges in schema public revoke all on sequences from anon;
alter default privileges in schema public revoke all on functions from anon;

-- ---------------------------------------------------------------------------
-- Enable RLS everywhere. No exceptions.
-- ---------------------------------------------------------------------------

alter table public.profiles                  enable row level security;
alter table public.role_default_capabilities enable row level security;
alter table public.profile_capability_grants enable row level security;
alter table public.audit_events              enable row level security;
alter table public.barangays                 enable row level security;
alter table public.vaccine_catalog           enable row level security;
alter table public.owners                    enable row level security;
alter table public.pets                      enable row level security;
alter table public.nfc_tags                  enable row level security;
alter table public.vaccination_records       enable row level security;
alter table public.scan_events               enable row level security;
alter table public.trusted_devices           enable row level security;
alter table public.sync_operations           enable row level security;

-- Force RLS even for the table owner, so a mistake in a SECURITY DEFINER
-- function cannot quietly bypass policy.
alter table public.owners                    force row level security;
alter table public.pets                      force row level security;
alter table public.vaccination_records       force row level security;
alter table public.nfc_tags                  force row level security;

-- ---------------------------------------------------------------------------
-- Column-level protection for the exact household point
-- ---------------------------------------------------------------------------

-- Even a user who may read an owner row may NOT read these columns directly.
revoke select (household_location, location_accuracy_m)
  on public.owners from authenticated;

-- How recently a scan still justifies seeing an exact location.
create or replace function public.location_scan_window()
returns interval
language sql
immutable
as $$ select interval '60 minutes' $$;

-- Entitlement check for one owner's precise coordinates.
create or replace function public.can_view_exact_location(p_owner_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select
    public.is_active_staff()
    and (
      -- Administrators and veterinary staff hold the capability outright.
      public.has_capability('view_exact_location')
      -- Field personnel earn it, per owner, through a recent successful scan
      -- of one of that owner's pets.
      or exists (
        select 1
        from public.scan_events se
        join public.pets p on p.id = se.pet_id
        where se.actor_id = auth.uid()
          and se.result = 'known'
          and p.owner_id = p_owner_id
          and se.occurred_at > now() - public.location_scan_window()
      )
    );
$$;

comment on function public.can_view_exact_location is
  'Capability, or a field scan of that owner''s pet within the scan window.';

-- The ONLY sanctioned read path for precise coordinates. Returns nothing at
-- all when the caller is not entitled, and records that the value was viewed.
--
-- VOLATILE, not STABLE, and deliberately so: it writes an access record, and a
-- STABLE function cannot. An earlier revision was marked STABLE and its comment
-- claimed the logging that its volatility class forbade — the read was
-- untracked while the code said otherwise.
--
-- The consequence for callers: PostgREST runs GET /rpc/ in a read-only
-- transaction, so this must be invoked as POST /rpc/get_household_location.
-- A GET will fail rather than quietly skip the logging.
create or replace function public.get_household_location(p_owner_id uuid)
returns table (longitude double precision, latitude double precision, accuracy_m numeric)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_found boolean;
begin
  if not public.can_view_exact_location(p_owner_id) then
    -- Return an empty set rather than raising: callers must not be able to
    -- distinguish "not allowed" from "no location on file" by error message.
    --
    -- Refusals are recorded too. A pattern of them against many households is
    -- the signal worth having, and it is invisible if only successes are kept.
    perform public.record_audit(
      'location.view_refused',
      'owners',
      p_owner_id,
      'Caller is not entitled to this household''s exact location.'
    );
    return;
  end if;

  select exists (
    select 1 from public.owners o
    where o.id = p_owner_id and o.household_location is not null
  ) into v_found;

  -- Note what happened and on what basis — never the coordinates themselves.
  -- An audit trail that quotes the sensitive value it is guarding turns every
  -- lookup into a second, permanent copy of it.
  perform public.record_audit(
    'location.viewed',
    'owners',
    p_owner_id,
    case
      when public.has_capability('view_exact_location')
        then 'Held view_exact_location outright.'
      else 'Earned by a recent scan of this household''s pet.'
    end,
    null,
    jsonb_build_object('location_on_file', v_found)
  );

  if not v_found then
    return;
  end if;

  return query
    select
      extensions.ST_X(o.household_location::extensions.geometry),
      extensions.ST_Y(o.household_location::extensions.geometry),
      o.location_accuracy_m
    from public.owners o
    where o.id = p_owner_id
      and o.household_location is not null;
end;
$$;

revoke all on function public.get_household_location(uuid) from public, anon;
grant execute on function public.get_household_location(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------

create policy profiles_self_read on public.profiles
  for select to authenticated
  using (id = auth.uid());

create policy profiles_staff_read on public.profiles
  for select to authenticated
  using (public.is_active_staff());

create policy profiles_self_update_display_name on public.profiles
  for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

-- Only user administrators may create profiles or change role/active.
create policy profiles_admin_insert on public.profiles
  for insert to authenticated
  with check (public.has_capability('manage_users'));

create policy profiles_admin_update on public.profiles
  for update to authenticated
  using (public.has_capability('manage_users'))
  with check (public.has_capability('manage_users'));

-- Deliberately no DELETE policy: profiles are deactivated, never removed.

-- ---------------------------------------------------------------------------
-- Capability tables
-- ---------------------------------------------------------------------------

create policy role_defaults_read on public.role_default_capabilities
  for select to authenticated
  using (public.is_active_staff());

create policy capability_grants_read on public.profile_capability_grants
  for select to authenticated
  using (profile_id = auth.uid() or public.has_capability('manage_users'));

create policy capability_grants_admin_write on public.profile_capability_grants
  for all to authenticated
  using (public.has_capability('manage_users'))
  with check (public.has_capability('manage_users'));

-- ---------------------------------------------------------------------------
-- Reference data — readable by any active staff member, writable by admins.
-- ---------------------------------------------------------------------------

create policy barangays_read on public.barangays
  for select to authenticated
  using (public.is_active_staff());

create policy barangays_admin_write on public.barangays
  for all to authenticated
  using (public.has_role('administrator'))
  with check (public.has_role('administrator'));

create policy vaccine_catalog_read on public.vaccine_catalog
  for select to authenticated
  using (public.is_active_staff());

create policy vaccine_catalog_admin_write on public.vaccine_catalog
  for all to authenticated
  using (public.has_role('administrator'))
  with check (public.has_role('administrator'));

-- ---------------------------------------------------------------------------
-- owners
-- ---------------------------------------------------------------------------

-- All active staff may read owner ROWS. The sensitive columns are already
-- unreadable via the column-level revoke above.
create policy owners_staff_read on public.owners
  for select to authenticated
  using (public.is_active_staff());

-- Field personnel may create drafts; staff may create records outright.
create policy owners_insert on public.owners
  for insert to authenticated
  with check (
    public.is_active_staff()
    and (
      public.has_capability('edit_verified_records')
      or registration_status = 'draft'
    )
  );

-- Verified records may only be amended by someone holding the capability.
-- Everyone else is limited to rows still in draft or pending.
create policy owners_update on public.owners
  for update to authenticated
  using (
    public.is_active_staff()
    and (
      public.has_capability('edit_verified_records')
      or registration_status in ('draft', 'pending')
    )
  )
  with check (
    public.is_active_staff()
    and (
      public.has_capability('edit_verified_records')
      or registration_status in ('draft', 'pending')
    )
  );

-- No DELETE policy anywhere: archive via archived_at, never hard-delete.

-- ---------------------------------------------------------------------------
-- pets
-- ---------------------------------------------------------------------------

create policy pets_staff_read on public.pets
  for select to authenticated
  using (public.is_active_staff());

create policy pets_insert on public.pets
  for insert to authenticated
  with check (
    public.is_active_staff()
    and (
      public.has_capability('edit_verified_records')
      or registration_status = 'draft'
    )
  );

create policy pets_update on public.pets
  for update to authenticated
  using (
    public.is_active_staff()
    and (
      public.has_capability('edit_verified_records')
      or registration_status in ('draft', 'pending')
    )
  )
  with check (
    public.is_active_staff()
    and (
      public.has_capability('edit_verified_records')
      or registration_status in ('draft', 'pending')
    )
  );

-- ---------------------------------------------------------------------------
-- nfc_tags
-- ---------------------------------------------------------------------------

-- Readable by active staff, but note token_hash is never selected by the app;
-- resolution happens server-side in migration 005.
create policy nfc_tags_staff_read on public.nfc_tags
  for select to authenticated
  using (public.is_active_staff());

create policy nfc_tags_manage on public.nfc_tags
  for all to authenticated
  using (public.has_capability('manage_tags'))
  with check (public.has_capability('manage_tags'));

-- ---------------------------------------------------------------------------
-- vaccination_records
-- ---------------------------------------------------------------------------

create policy vaccinations_staff_read on public.vaccination_records
  for select to authenticated
  using (public.is_active_staff());

create policy vaccinations_manage on public.vaccination_records
  for all to authenticated
  using (public.has_capability('manage_vaccinations'))
  with check (public.has_capability('manage_vaccinations'));

-- ---------------------------------------------------------------------------
-- scan_events
-- ---------------------------------------------------------------------------

-- Staff see their own scan history; audit-log holders see everything.
create policy scan_events_read on public.scan_events
  for select to authenticated
  using (
    public.is_active_staff()
    and (actor_id = auth.uid() or public.has_capability('view_audit_log'))
  );

-- Scans are written by the resolver RPC (migration 005), not by clients
-- directly, so there is deliberately no INSERT policy here.

-- ---------------------------------------------------------------------------
-- trusted_devices
-- ---------------------------------------------------------------------------

create policy trusted_devices_own on public.trusted_devices
  for all to authenticated
  using (profile_id = auth.uid() or public.has_capability('manage_users'))
  with check (profile_id = auth.uid() or public.has_capability('manage_users'));

-- ---------------------------------------------------------------------------
-- sync_operations
-- ---------------------------------------------------------------------------

create policy sync_operations_own on public.sync_operations
  for select to authenticated
  using (profile_id = auth.uid() or public.has_capability('view_audit_log'));

create policy sync_operations_enqueue on public.sync_operations
  for insert to authenticated
  with check (public.is_active_staff() and profile_id = auth.uid());

-- ---------------------------------------------------------------------------
-- audit_events
-- ---------------------------------------------------------------------------

create policy audit_events_read on public.audit_events
  for select to authenticated
  using (public.has_capability('view_audit_log'));

-- No INSERT policy: writes go through public.record_audit(), which is
-- SECURITY DEFINER. No UPDATE/DELETE policy, and the immutability triggers
-- from migration 001 refuse them regardless.
