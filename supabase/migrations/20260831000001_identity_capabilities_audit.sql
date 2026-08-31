-- ============================================================================
-- IdentiPet — Migration 001
-- Identity, explicit capabilities, and the immutable audit log.
--
-- Design rules enforced here:
--   * Credentials live in auth.users. public.profiles holds staff metadata only.
--     There is NO password column anywhere in this schema, ever.
--   * Authorization is expressed as explicit capabilities, never by hiding UI.
--     A role carries default capabilities; individual profiles may be granted
--     or revoked a capability as a recorded exception.
--   * audit_events is append-only. UPDATE and DELETE are blocked by trigger
--     as well as by privilege, so even a privileged path cannot rewrite it.
-- ============================================================================

create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists citext with schema extensions;

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------

create type public.user_role as enum (
  'administrator',
  'veterinary_staff',
  'field_personnel'
);

-- Exceptional permissions. Anything a role should not do by default, but which
-- may be granted to a specific person, is named here.
create type public.capability as enum (
  'manage_users',            -- activate/deactivate staff, assign roles
  'manage_tags',             -- issue / write / replace / deactivate NFC tags
  'manage_vaccinations',     -- create and correct vaccination records
  'edit_verified_records',   -- amend records already marked verified
  'view_exact_location',     -- see precise household coordinates
  'view_aggregate_map',      -- see the clustered multi-household map
  'export_reports',          -- download CSV extracts
  'view_audit_log'           -- read the audit and scan history
);

-- ---------------------------------------------------------------------------
-- Shared trigger helpers
-- ---------------------------------------------------------------------------

create or replace function public.tg_set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- Optimistic concurrency. Every mutable business row carries `version`, which
-- increments on write. The sync engine compares a client's base_version against
-- this to detect conflicts instead of silently overwriting.
create or replace function public.tg_bump_version()
returns trigger
language plpgsql
as $$
begin
  new.version := coalesce(old.version, 0) + 1;
  new.updated_at := now();
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- profiles
-- ---------------------------------------------------------------------------

create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  display_name  text        not null check (length(btrim(display_name)) between 1 and 120),
  role          public.user_role not null default 'field_personnel',
  active        boolean     not null default true,
  -- Soft deactivation only; staff rows are never hard-deleted because audit
  -- and scan history reference them.
  deactivated_at timestamptz,
  deactivated_by uuid references public.profiles (id),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  version       integer     not null default 1,

  constraint profiles_deactivation_coherent
    check ((active and deactivated_at is null) or (not active and deactivated_at is not null))
);

comment on table public.profiles is
  'Staff metadata linked 1:1 to auth.users. Never stores credentials.';

create index profiles_role_active_idx on public.profiles (role) where active;

create trigger profiles_bump_version
  before update on public.profiles
  for each row execute function public.tg_bump_version();

-- ---------------------------------------------------------------------------
-- Capability model
-- ---------------------------------------------------------------------------

-- Defaults per role, per the pilot's agreed permission matrix.
create table public.role_default_capabilities (
  role       public.user_role not null,
  capability public.capability not null,
  primary key (role, capability)
);

insert into public.role_default_capabilities (role, capability) values
  -- Administrator: everything.
  ('administrator', 'manage_users'),
  ('administrator', 'manage_tags'),
  ('administrator', 'manage_vaccinations'),
  ('administrator', 'edit_verified_records'),
  ('administrator', 'view_exact_location'),
  ('administrator', 'view_aggregate_map'),
  ('administrator', 'export_reports'),
  ('administrator', 'view_audit_log'),
  -- Veterinary staff: full clinical and tag management, no user administration.
  ('veterinary_staff', 'manage_tags'),
  ('veterinary_staff', 'manage_vaccinations'),
  ('veterinary_staff', 'edit_verified_records'),
  ('veterinary_staff', 'view_exact_location'),
  ('veterinary_staff', 'view_aggregate_map');
  -- Field personnel: no default capabilities. Exact location is reachable only
  -- through a valid operational scan (enforced in migration 004), never by role.

-- Per-person exceptions, in both directions, always attributed and reasoned.
create table public.profile_capability_grants (
  id          uuid primary key default extensions.gen_random_uuid(),
  profile_id  uuid not null references public.profiles (id) on delete cascade,
  capability  public.capability not null,
  granted     boolean not null,  -- false = explicit revocation of a role default
  reason      text not null check (length(btrim(reason)) >= 3),
  granted_by  uuid not null references public.profiles (id),
  created_at  timestamptz not null default now(),
  expires_at  timestamptz,
  unique (profile_id, capability)
);

comment on table public.profile_capability_grants is
  'Explicit per-person permission exceptions. Overrides role_default_capabilities.';

-- ---------------------------------------------------------------------------
-- Authorization helpers
--
-- SECURITY DEFINER + a pinned search_path so policies can call these without
-- granting callers direct read access to the underlying tables.
-- ---------------------------------------------------------------------------

create or replace function public.current_profile()
returns public.profiles
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p.* from public.profiles p where p.id = auth.uid();
$$;

create or replace function public.is_active_staff()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p where p.id = auth.uid() and p.active
  );
$$;

create or replace function public.has_role(target public.user_role)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.active and p.role = target
  );
$$;

-- Effective capability = explicit grant if present and unexpired,
-- otherwise the role default. Inactive staff have no capabilities at all.
create or replace function public.has_capability(target public.capability)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with me as (
    select p.id, p.role from public.profiles p where p.id = auth.uid() and p.active
  ),
  override as (
    select g.granted
    from public.profile_capability_grants g
    join me on me.id = g.profile_id
    where g.capability = target
      and (g.expires_at is null or g.expires_at > now())
  )
  select coalesce(
    (select granted from override),
    exists (
      select 1
      from public.role_default_capabilities d
      join me on me.role = d.role
      where d.capability = target
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- audit_events — append-only
-- ---------------------------------------------------------------------------

create table public.audit_events (
  id            bigint generated always as identity primary key,
  occurred_at   timestamptz not null default now(),
  actor_id      uuid references public.profiles (id),
  actor_role    public.user_role,
  action        text not null check (length(btrim(action)) between 1 and 80),
  entity_table  text not null,
  entity_id     uuid,
  reason        text,
  -- Redacted snapshots. Callers must not place credentials, tokens or raw
  -- token hashes in here; migration 004 stores only tag token *hashes* and
  -- never writes them to audit metadata.
  before_data   jsonb,
  after_data    jsonb
);

comment on table public.audit_events is
  'Immutable audit trail. Append-only: UPDATE and DELETE are refused by trigger.';

create index audit_events_entity_idx on public.audit_events (entity_table, entity_id, occurred_at desc);
create index audit_events_actor_idx  on public.audit_events (actor_id, occurred_at desc);
create index audit_events_time_idx   on public.audit_events (occurred_at desc);

create or replace function public.tg_audit_events_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception
    'audit_events is append-only; % is not permitted', tg_op
    using errcode = 'restrict_violation';
end;
$$;

create trigger audit_events_no_update
  before update on public.audit_events
  for each row execute function public.tg_audit_events_immutable();

create trigger audit_events_no_delete
  before delete on public.audit_events
  for each row execute function public.tg_audit_events_immutable();

-- Convenience writer used by the privileged RPCs in migration 005.
create or replace function public.record_audit(
  p_action       text,
  p_entity_table text,
  p_entity_id    uuid,
  p_reason       text default null,
  p_before       jsonb default null,
  p_after        jsonb default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_role public.user_role;
begin
  select role into v_role from public.profiles where id = auth.uid();

  insert into public.audit_events
    (actor_id, actor_role, action, entity_table, entity_id, reason, before_data, after_data)
  values
    (auth.uid(), v_role, p_action, p_entity_table, p_entity_id, p_reason, p_before, p_after);
end;
$$;
