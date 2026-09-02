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
--
-- This was written as
--
--   revoke select (household_location, location_accuracy_m)
--     on public.owners from authenticated;
--
-- and it did NOTHING. In PostgreSQL a table-level SELECT grant subsumes
-- column-level ones, so revoking a column privilege while the table privilege
-- stands removes nothing at all. Supabase's default privileges grant ALL on
-- every new table in `public` to anon, authenticated and service_role, so the
-- table grant was always there.
--
-- The consequence was not theoretical, and it was measured rather than
-- reasoned about: a field_personnel account with `has_capability(
-- 'view_exact_location')` = false, for whom `get_household_location()`
-- correctly returned zero rows, could still run
--
--   select household_location from public.owners;
--
-- and read every household's exact point — 124.6412, 8.4761 for the probe
-- household. The capability gate was bypassable by anyone able to issue a
-- query, and the bypass left NO audit record, because the logging lives inside
-- the function being sidestepped.
--
-- The static lint checked that the revoke statement was present. It was
-- present. Presence is not effect, and nothing could tell the difference until
-- the SQL actually ran.
--
-- The correct shape: drop the table-level grant, then grant back exactly the
-- columns that may be read.
revoke select on public.owners from authenticated;

do $$
declare
  v_columns text;
begin
  /*
    Generated rather than typed out. Twenty-two column names in a hand-written
    list is a transcription error waiting to happen, and the failure mode of
    that error is a column silently becoming unreadable — or, far worse, the
    two protected ones silently being included.

    A column added to this table LATER is not granted, so it is unreadable
    until someone comes back here. That is deliberate: fail-closed is the right
    default for the table holding household addresses.
  */
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_columns
  from information_schema.columns
  where table_schema = 'public'
    and table_name   = 'owners'
    and column_name not in ('household_location', 'location_accuracy_m');

  execute format('grant select (%s) on public.owners to authenticated', v_columns);
end $$;

/*
  The migration proves its own effect.

  The whole defect above was a statement that looked right and did nothing, so
  this one refuses to leave that possible a second time: it asks the catalogue
  whether `authenticated` can still select the two protected columns, and
  aborts the migration if it can. A privilege check is cheap; discovering this
  in a pilot is not.
*/
do $$
declare
  v_leaked text;
begin
  select string_agg(column_name, ', ')
    into v_leaked
  from information_schema.column_privileges
  where table_schema   = 'public'
    and table_name     = 'owners'
    and grantee        = 'authenticated'
    and privilege_type = 'SELECT'
    and column_name in ('household_location', 'location_accuracy_m');

  if v_leaked is not null then
    raise exception
      'owners.% is still selectable by authenticated — the exact household point is exposed',
      v_leaked;
  end if;
end $$;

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

-- ---------------------------------------------------------------------------
-- Recording a household point
-- ---------------------------------------------------------------------------

/*
  The only sanctioned WRITE path for precise coordinates, mirroring
  `get_household_location` on the read side.

  It exists because the application cannot construct the value. Migration 004
  revokes `household_location` from `authenticated`, and a client that composed
  the geography itself would have to send well-known text or hex-encoded WKB
  through PostgREST — two round trips, a serialisation nobody reviews, and the
  longitude/latitude order restated in a second place. `make_household_point`
  already documents that order; this keeps it the only place it is written.

  SECURITY INVOKER, deliberately and unlike its read-side counterpart. The read
  needs definer rights to consult scan history the caller cannot see. A write
  needs no such thing: `owners_update` should decide whether this person may
  amend this household, and a definer function here would bypass exactly the
  policy that matters.

  Consent and source are required arguments rather than optional ones, because
  the CHECK constraints refuse a point without them anyway. Making them
  parameters means the refusal happens with a name attached instead of as a
  constraint violation on a column the caller never mentioned.
*/
create or replace function public.capture_household_location(
  p_owner_id    uuid,
  p_longitude   double precision,
  p_latitude    double precision,
  p_accuracy_m  numeric,
  p_source      public.location_source
)
returns void
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $$
begin
  update public.owners
     set household_location   = public.make_household_point(p_longitude, p_latitude),
         location_accuracy_m  = p_accuracy_m,
         location_source      = p_source,
         location_consent_at  = now(),
         -- Capturing is not verifying. Someone holding the capability confirms
         -- the point separately; a capture must never mark itself verified.
         location_verified_at = null
   where id = p_owner_id
     and archived_at is null;

  if not found then
    -- Covers "no such household", "it is archived", and "the policy refused
    -- you" without distinguishing them. Which one it was is not something the
    -- caller is entitled to learn.
    raise exception 'That household could not be updated.'
      using errcode = 'no_data_found';
  end if;
end;
$$;

comment on function public.capture_household_location is
  'Records a household point. INVOKER rights, so owners_update decides.';

revoke all on function
  public.capture_household_location(uuid, double precision, double precision, numeric, public.location_source)
  from public, anon;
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

/*
  Replacing a collar tag, atomically.

  Two writes that must not be separable: retire the old tag, then issue its
  replacement pointing back at it. The order matters as much as the atomicity —
  `nfc_tags_one_active_per_pet` is a partial unique index over `issued` and
  `active`, so inserting before retiring would violate it, and retiring without
  inserting would leave an animal with no live tag and no record of why.

  Done in the application as two statements, a failure between them leaves
  exactly that state. In one function it cannot happen.

  SECURITY INVOKER: `nfc_tags_manage` decides whether this caller holds
  `manage_tags`, and that check is the point rather than an obstacle.

  Only the DIGEST crosses this boundary. The plaintext token exists on the
  physical tag and, briefly, in the response to whoever issued it; it is never
  a parameter here and never stored.
*/
create or replace function public.replace_nfc_tag(
  p_old_tag_id     uuid,
  p_new_token_hash text,
  p_reason         text
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $$
declare
  v_pet_id uuid;
  v_new_id uuid;
begin
  update public.nfc_tags
     set status         = 'replaced',
         revoked_at     = now(),
         revoked_by     = auth.uid(),
         revoked_reason = p_reason
   where id = p_old_tag_id
     and status in ('issued', 'active')
  returning pet_id into v_pet_id;

  if v_pet_id is null then
    -- Missing, or already inactive. The caller says "that tag is already
    -- inactive" without the function having to distinguish them.
    raise exception 'That tag cannot be replaced.'
      using errcode = 'no_data_found';
  end if;

  insert into public.nfc_tags (pet_id, token_hash, status, issued_by, replaced_tag_id)
  values (v_pet_id, p_new_token_hash, 'issued', auth.uid(), p_old_tag_id)
  returning id into v_new_id;

  return v_new_id;
end;
$$;

comment on function public.replace_nfc_tag is
  'Retires a tag and issues its replacement in one transaction. Digest only.';

revoke all on function public.replace_nfc_tag(uuid, text, text) from public, anon;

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

/*
  Correcting a vaccination, atomically.

  A correction is two writes — archive the original with a reason, insert the
  replacement pointing back at it — and they must both happen or neither. Two
  separate statements from the application cannot promise that: PostgREST runs
  each in its own transaction, so a failure between them leaves a clinical
  record archived with no replacement, which reads as a vaccination that never
  happened.

  SECURITY INVOKER. `vaccinations_manage` decides whether this caller may do it
  at all, and a definer function here would be a way around the capability
  rather than a way to apply it.

  The reason is required by the signature as well as by the CHECK constraint,
  because a correction without one is unauditable — the whole point of keeping
  the original is being able to say why it was replaced.
*/
create or replace function public.correct_vaccination(
  p_original_id      uuid,
  p_reason           text,
  p_vaccine_name     text,
  p_date_administered date,
  p_next_due_date    date,
  p_dose             text,
  p_manufacturer     text,
  p_batch_lot        text,
  p_administered_by  text,
  p_facility         text,
  p_notes            text
)
returns uuid
language plpgsql
volatile
security invoker
set search_path = public, pg_temp
as $$
declare
  v_pet_id uuid;
  v_new_id uuid;
begin
  /*
    Archive the original, but only if it is not archived already. Correcting a
    record that has been superseded would fork the history into two competing
    chains, and the `not found` below tells the caller to correct the current
    record instead.
  */
  update public.vaccination_records
     set archived_at    = now(),
         archived_by    = auth.uid(),
         archive_reason = p_reason
   where id = p_original_id
     and archived_at is null
  returning pet_id into v_pet_id;

  if v_pet_id is null then
    raise exception 'That vaccination record cannot be corrected.'
      using errcode = 'no_data_found';
  end if;

  insert into public.vaccination_records (
    pet_id, vaccine_name, date_administered, next_due_date, dose, manufacturer,
    batch_lot, administered_by, facility, notes,
    corrected_from_id, correction_reason, created_by, updated_by
  ) values (
    v_pet_id, p_vaccine_name, p_date_administered, p_next_due_date, p_dose,
    p_manufacturer, p_batch_lot, p_administered_by, p_facility, p_notes,
    p_original_id, p_reason, auth.uid(), auth.uid()
  )
  returning id into v_new_id;

  return v_new_id;
end;
$$;

comment on function public.correct_vaccination is
  'Archives a vaccination and inserts its replacement in one transaction.';

revoke all on function public.correct_vaccination(
  uuid, text, text, date, date, text, text, text, text, text, text
) from public, anon;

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
