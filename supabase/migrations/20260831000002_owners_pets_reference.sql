-- ============================================================================
-- IdentiPet — Migration 002
-- Owners (with household geography), pets, and pilot reference data.
--
-- Design rules enforced here:
--   * Household location is a single extensions.geography(Point,4326) column
--     with a GiST index. There are deliberately NO float lat/lng columns —
--     splitting a point into two floats loses the spatial type and silently
--     invites lat/lng transposition.
--   * Coordinate order is ALWAYS longitude first, latitude second, matching
--     PostGIS ST_MakePoint(lon, lat). The helper below is the only sanctioned
--     way to build a household point.
--   * A pet's age is DERIVED from birth_date. Storing an age guarantees it
--     becomes wrong.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------

create type public.pet_species as enum ('dog', 'cat', 'other');

create type public.pet_sex as enum ('male', 'female', 'unknown');

create type public.registration_status as enum (
  'draft',      -- captured in the field, not yet checked by staff
  'pending',    -- submitted, awaiting verification
  'verified',   -- confirmed by veterinary staff or an administrator
  'rejected'    -- reviewed and refused, retained for audit
);

create type public.location_source as enum (
  'device_gps',      -- one-shot geolocation on the capturing device
  'manual_pin',      -- staff dropped or dragged a pin
  'address_lookup'   -- reserved for the disabled-by-default geocoder adapter
);

-- ---------------------------------------------------------------------------
-- Reference data: pilot area
-- ---------------------------------------------------------------------------

create table public.barangays (
  id          uuid primary key default extensions.gen_random_uuid(),
  code        text not null unique,
  name        text not null,
  -- Administrative boundary. Household points are validated against the union
  -- of these before a registration can be verified.
  boundary    extensions.geography(MultiPolygon, 4326),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index barangays_boundary_idx on public.barangays using gist (boundary);

create trigger barangays_touch
  before update on public.barangays
  for each row execute function public.tg_set_updated_at();

create table public.vaccine_catalog (
  id            uuid primary key default extensions.gen_random_uuid(),
  code          text not null unique,
  name          text not null,
  species       public.pet_species[] not null default '{dog,cat}',
  -- Nominal interval to the next dose, used to propose next_due_date. Staff can
  -- always override; this is a default, not a constraint.
  default_interval_days integer check (default_interval_days > 0),
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

create trigger vaccine_catalog_touch
  before update on public.vaccine_catalog
  for each row execute function public.tg_set_updated_at();

-- ---------------------------------------------------------------------------
-- Spatial helpers
-- ---------------------------------------------------------------------------

-- The ONLY sanctioned constructor for a household point. Named arguments make
-- transposition a compile-time-visible mistake rather than a silent one.
create or replace function public.make_household_point(
  longitude double precision,
  latitude  double precision
)
returns extensions.geography(Point, 4326)
language plpgsql
immutable
as $$
begin
  if longitude is null or latitude is null then
    return null;
  end if;

  if longitude < -180 or longitude > 180 then
    raise exception 'longitude % out of range [-180,180]', longitude
      using errcode = 'check_violation';
  end if;

  if latitude < -90 or latitude > 90 then
    raise exception 'latitude % out of range [-90,90]', latitude
      using errcode = 'check_violation';
  end if;

  return extensions.ST_SetSRID(extensions.ST_MakePoint(longitude, latitude), 4326)::extensions.geography;
end;
$$;

comment on function public.make_household_point is
  'Builds a household point. Longitude FIRST, latitude second. Use nothing else.';

-- Is a point inside the active pilot area?
create or replace function public.is_within_pilot_area(pt extensions.geography(Point, 4326))
returns boolean
language sql
stable
as $$
  select case
    when pt is null then false
    -- If no boundary has been loaded yet, do not silently accept everything.
    when not exists (select 1 from public.barangays where active and boundary is not null) then false
    else exists (
      select 1 from public.barangays b
      where b.active and b.boundary is not null
        and extensions.ST_Intersects(b.boundary, pt)
    )
  end;
$$;

-- ---------------------------------------------------------------------------
-- owners
-- ---------------------------------------------------------------------------

create table public.owners (
  id                  uuid primary key default extensions.gen_random_uuid(),

  -- Normalised name parts. `full_name` is generated so search and duplicate
  -- detection have one canonical target.
  first_name          text not null check (length(btrim(first_name)) between 1 and 80),
  middle_name         text check (length(btrim(middle_name)) <= 80),
  last_name           text not null check (length(btrim(last_name)) between 1 and 80),
  full_name           text generated always as (
                        btrim(
                          btrim(first_name) || ' ' ||
                          coalesce(btrim(middle_name) || ' ', '') ||
                          btrim(last_name)
                        )
                      ) stored,

  contact_number      text check (contact_number ~ '^[0-9+][0-9 ()+-]{6,19}$'),
  email               extensions.citext check (email is null or email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),

  address_line        text,
  barangay_id         uuid references public.barangays (id),

  -- SENSITIVE. Exposure is gated by capability and, for field personnel, by a
  -- recent valid scan. See migration 004 policies.
  household_location  extensions.geography(Point, 4326),
  location_accuracy_m numeric(7, 2) check (location_accuracy_m is null or location_accuracy_m >= 0),
  location_source     public.location_source,
  location_verified_at timestamptz,
  location_verified_by uuid references public.profiles (id),
  location_consent_at  timestamptz,

  /*
    WHETHER a household has been located, as opposed to WHERE it is.

    Migration 004 makes `household_location` unreadable by `authenticated`, so
    an application that may legitimately show "no household location" on a list
    row has no way to work that out — the column it would test is the one it is
    forbidden to select.

    Derived by the database rather than computed by a caller, because a caller
    that can compute it is a caller that can read the point. This exposes one
    bit: that a point exists. That is the same bit the owners list already
    shows as a warning chip, and it is deliberately NOT sensitive — knowing a
    household has been visited is not knowing where it is.

    STORED rather than a view, so it is covered by the same column grants as
    everything else and cannot be forgotten when the grants are regenerated.
  */
  has_household_location boolean
    generated always as (household_location is not null) stored,

  registration_status public.registration_status not null default 'draft',

  created_at          timestamptz not null default now(),
  created_by          uuid references public.profiles (id),
  updated_at          timestamptz not null default now(),
  updated_by          uuid references public.profiles (id),
  version             integer     not null default 1,
  archived_at         timestamptz,
  archived_by         uuid references public.profiles (id),
  archive_reason      text,

  -- A recorded location must say where it came from.
  constraint owners_location_has_source
    check (household_location is null or location_source is not null),
  -- Consent must be captured before a location is stored.
  constraint owners_location_requires_consent
    check (household_location is null or location_consent_at is not null),
  constraint owners_archive_coherent
    check ((archived_at is null and archive_reason is null)
        or (archived_at is not null and archive_reason is not null))
);

comment on column public.owners.household_location is
  'SENSITIVE registered household point (lon,lat). Never exposed anonymously.';

-- The spatial index the admin map's bbox query depends on.
create index owners_household_location_idx
  on public.owners using gist (household_location);

create index owners_barangay_idx on public.owners (barangay_id) where archived_at is null;
create index owners_status_idx   on public.owners (registration_status) where archived_at is null;

-- Duplicate-warning support: trigram search over the canonical name.
create extension if not exists pg_trgm with schema extensions;
create index owners_full_name_trgm_idx
  on public.owners using gin (full_name extensions.gin_trgm_ops);

create trigger owners_bump_version
  before update on public.owners
  for each row execute function public.tg_bump_version();

-- ---------------------------------------------------------------------------
-- pets
-- ---------------------------------------------------------------------------

create table public.pets (
  id                    uuid primary key default extensions.gen_random_uuid(),
  owner_id              uuid not null references public.owners (id) on delete restrict,

  name                  text not null check (length(btrim(name)) between 1 and 80),
  species               public.pet_species not null,
  breed                 text check (length(btrim(breed)) <= 80),
  sex                   public.pet_sex not null default 'unknown',
  color                 text check (length(btrim(color)) <= 80),
  birth_date            date check (birth_date <= current_date),
  distinguishing_marks  text check (length(distinguishing_marks) <= 2000),

  -- Object path inside the PRIVATE pet-photos bucket. Never a public URL.
  photo_path            text,
  photo_thumb_path      text,

  registration_status   public.registration_status not null default 'draft',

  created_at            timestamptz not null default now(),
  created_by            uuid references public.profiles (id),
  updated_at            timestamptz not null default now(),
  updated_by            uuid references public.profiles (id),
  version               integer     not null default 1,
  archived_at           timestamptz,
  archived_by           uuid references public.profiles (id),
  archive_reason        text,

  constraint pets_archive_coherent
    check ((archived_at is null and archive_reason is null)
        or (archived_at is not null and archive_reason is not null))
);

comment on table public.pets is
  'Age is DERIVED from birth_date via public.pet_age_months(). Never stored.';

create index pets_owner_idx   on public.pets (owner_id) where archived_at is null;
create index pets_species_idx on public.pets (species)  where archived_at is null;
create index pets_name_trgm_idx
  on public.pets using gin (name extensions.gin_trgm_ops);

create trigger pets_bump_version
  before update on public.pets
  for each row execute function public.tg_bump_version();

-- Derived age. Returns null when birth_date is unknown, which is common for
-- rescued and adopted animals and must stay representable.
create or replace function public.pet_age_months(birth date)
returns integer
language sql
immutable
as $$
  select case
    when birth is null then null
    else (extract(year from age(current_date, birth)) * 12
        + extract(month from age(current_date, birth)))::integer
  end;
$$;
