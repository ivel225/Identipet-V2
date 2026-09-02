-- ============================================================================
-- IdentiPet — Migration 003
-- NFC tags, vaccination records, scan telemetry, and the sync outbox.
--
-- Design rules enforced here:
--   * A tag stores ONLY a hash of its opaque token. The plaintext token exists
--     on the physical tag and briefly in the issuing response; it is never
--     persisted. A database leak therefore does not let anyone forge a tag.
--   * At most ONE active tag per pet, enforced by a partial unique index rather
--     than by application code.
--   * Replacement history is preserved via replaced_tag_id; tags are revoked,
--     never deleted.
--   * sync_operations.client_operation_id is UNIQUE. This is what makes retry
--     idempotent, which matters because this Next.js version can re-send a
--     Server Action automatically after a connectivity drop.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------

create type public.tag_status as enum (
  'issued',     -- token generated, not yet written/verified on hardware
  'active',     -- written to a tag and read back successfully
  'replaced',   -- superseded by a newer tag
  'revoked'     -- deliberately deactivated (lost collar, damaged tag, error)
);

create type public.scan_result as enum (
  'known',            -- resolved to an active tag the caller may see
  'unknown',          -- well-formed token, no matching tag
  'inactive',         -- matched a replaced or revoked tag
  'unauthorized',     -- caller not permitted to resolve
  'malformed',        -- payload failed format validation
  'rate_limited'      -- refused by the resolver's rate limit
);

create type public.scan_source as enum ('online', 'offline_queued');

create type public.sync_status as enum (
  'pending',
  'processing',
  'applied',
  'conflict',   -- base_version stale; needs human resolution, never auto-merge
  'failed'
);

create type public.sync_entity as enum (
  'owner_draft',
  'pet_draft',
  -- Spelled to match `syncEntitySchema` in packages/domain/src/sync-contract.ts.
  -- It was 'location_capture' here and 'household_location' there, which nothing
  -- caught because the database has never run: every offline location the mobile
  -- outbox queued would have been refused by this enum at the moment of
  -- migration, taking the whole offline capture flow with it. The name is
  -- referenced once — here — while the other spelling appears thirteen times
  -- across the outbox, the sync apply path and the contract, so this side moved.
  'household_location',
  -- Reserved. The database can queue an offline scan; the first release's
  -- contract deliberately does not, per the comment on syncEntitySchema. A
  -- parity test allows this one value to exist on the SQL side alone.
  'scan_event'
);

-- ---------------------------------------------------------------------------
-- nfc_tags
-- ---------------------------------------------------------------------------

create table public.nfc_tags (
  id                uuid primary key default extensions.gen_random_uuid(),
  pet_id            uuid not null references public.pets (id) on delete restrict,

  -- SHA-256 of the opaque token, hex-encoded. The token itself is a 128-bit
  -- random value carried in the payload `identipet:v1:<token>`.
  -- NOTE: no PII of any kind is ever written to a tag.
  token_hash        text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),

  status            public.tag_status not null default 'issued',

  issued_by         uuid references public.profiles (id),
  issued_at         timestamptz not null default now(),
  -- Set when the tag has been written AND read back successfully.
  verified_at       timestamptz,
  verified_by       uuid references public.profiles (id),

  revoked_at        timestamptz,
  revoked_by        uuid references public.profiles (id),
  revoked_reason    text,

  -- The tag this one supersedes, preserving replacement history.
  replaced_tag_id   uuid references public.nfc_tags (id),

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  version           integer     not null default 1,

  constraint nfc_tags_revocation_coherent
    check ((status in ('replaced', 'revoked')) = (revoked_at is not null)),
  constraint nfc_tags_revocation_has_reason
    check (revoked_at is null or length(btrim(coalesce(revoked_reason, ''))) >= 3),
  constraint nfc_tags_active_is_verified
    check (status <> 'active' or verified_at is not null),
  constraint nfc_tags_no_self_replacement
    check (replaced_tag_id is null or replaced_tag_id <> id)
);

comment on column public.nfc_tags.token_hash is
  'SHA-256 hex of the opaque tag token. Plaintext token is NEVER stored.';

-- THE constraint that guarantees a pet cannot have two live tags at once.
create unique index nfc_tags_one_active_per_pet
  on public.nfc_tags (pet_id)
  where status in ('issued', 'active');

create index nfc_tags_pet_idx    on public.nfc_tags (pet_id, issued_at desc);
create index nfc_tags_status_idx on public.nfc_tags (status);

create trigger nfc_tags_bump_version
  before update on public.nfc_tags
  for each row execute function public.tg_bump_version();

-- ---------------------------------------------------------------------------
-- vaccination_records
-- ---------------------------------------------------------------------------

create table public.vaccination_records (
  id                 uuid primary key default extensions.gen_random_uuid(),
  pet_id             uuid not null references public.pets (id) on delete restrict,
  vaccine_id         uuid references public.vaccine_catalog (id),

  -- Denormalised at time of administration so history stays truthful even if
  -- the catalog entry is later renamed or deactivated.
  vaccine_name       text not null check (length(btrim(vaccine_name)) between 1 and 120),

  date_administered  date not null check (date_administered <= current_date),
  next_due_date      date,
  dose               text check (length(btrim(dose)) <= 40),
  manufacturer       text check (length(btrim(manufacturer)) <= 120),
  batch_lot          text check (length(btrim(batch_lot)) <= 80),
  administered_by    text check (length(btrim(administered_by)) <= 120),
  facility           text check (length(btrim(facility)) <= 160),
  notes              text check (length(notes) <= 2000),

  -- Corrections are recorded, not overwritten.
  corrected_from_id  uuid references public.vaccination_records (id),
  correction_reason  text,

  created_at         timestamptz not null default now(),
  created_by         uuid references public.profiles (id),
  updated_at         timestamptz not null default now(),
  updated_by         uuid references public.profiles (id),
  version            integer     not null default 1,
  archived_at        timestamptz,
  archived_by        uuid references public.profiles (id),
  archive_reason     text,

  constraint vaccination_next_due_after_administered
    check (next_due_date is null or next_due_date >= date_administered),
  constraint vaccination_correction_has_reason
    check (corrected_from_id is null or length(btrim(coalesce(correction_reason, ''))) >= 3),
  constraint vaccination_archive_coherent
    check ((archived_at is null and archive_reason is null)
        or (archived_at is not null and archive_reason is not null))
);

create index vaccination_pet_idx
  on public.vaccination_records (pet_id, date_administered desc)
  where archived_at is null;

create index vaccination_due_idx
  on public.vaccination_records (next_due_date)
  where archived_at is null and next_due_date is not null;

create trigger vaccination_records_bump_version
  before update on public.vaccination_records
  for each row execute function public.tg_bump_version();

-- ---------------------------------------------------------------------------
-- scan_events
-- ---------------------------------------------------------------------------

create table public.scan_events (
  id             bigint generated always as identity primary key,
  occurred_at    timestamptz not null default now(),

  -- Null when the scanned token matched nothing — we still log the attempt.
  tag_id         uuid references public.nfc_tags (id),
  pet_id         uuid references public.pets (id),

  actor_id       uuid references public.profiles (id),
  device_id      uuid,

  result         public.scan_result not null,
  source         public.scan_source not null default 'online',

  -- Only populated when the scan-location feature flag is approved and on.
  -- Defaults to null; the resolver refuses to write it otherwise.
  scan_location  extensions.geography(Point, 4326),

  -- Correlates an offline-captured scan with its queued sync operation.
  client_operation_id uuid
);

comment on column public.scan_events.scan_location is
  'Optional and OFF by default. Requires an approved feature flag.';

create index scan_events_time_idx   on public.scan_events (occurred_at desc);
create index scan_events_actor_idx  on public.scan_events (actor_id, occurred_at desc);
create index scan_events_pet_idx    on public.scan_events (pet_id, occurred_at desc);
create index scan_events_result_idx on public.scan_events (result, occurred_at desc);

-- Supports the field-personnel "recent valid scan" location gate in migration 004.
create index scan_events_recent_known_idx
  on public.scan_events (actor_id, pet_id, occurred_at desc)
  where result = 'known';

-- ---------------------------------------------------------------------------
-- trusted_devices
-- ---------------------------------------------------------------------------

create table public.trusted_devices (
  id            uuid primary key default extensions.gen_random_uuid(),
  profile_id    uuid not null references public.profiles (id) on delete cascade,
  label         text not null check (length(btrim(label)) between 1 and 80),
  user_agent    text,
  registered_at timestamptz not null default now(),
  last_seen_at  timestamptz,
  -- Revoking a device is what forces its local protected cache to be purged.
  revoked_at    timestamptz,
  revoked_by    uuid references public.profiles (id),
  expires_at    timestamptz
);

create index trusted_devices_profile_idx
  on public.trusted_devices (profile_id)
  where revoked_at is null;

-- ---------------------------------------------------------------------------
-- sync_operations
-- ---------------------------------------------------------------------------

create table public.sync_operations (
  id                  uuid primary key default extensions.gen_random_uuid(),

  -- Generated on the client BEFORE the first send attempt and reused for every
  -- retry. The unique constraint is what makes replay a no-op instead of a
  -- duplicate write.
  client_operation_id uuid not null unique,

  profile_id          uuid not null references public.profiles (id),
  device_id           uuid,

  entity              public.sync_entity not null,
  entity_id           uuid,
  -- Version the client had when it composed the change. Compared against the
  -- live row; a mismatch is a conflict, never a silent overwrite.
  base_version        integer,
  operation           text not null check (operation in ('insert', 'update')),
  payload             jsonb not null,

  status              public.sync_status not null default 'pending',
  retries             integer not null default 0 check (retries >= 0),
  -- Operator-safe message only. Never a stack trace, connection string or token.
  error_message       text check (length(error_message) <= 500),

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  processed_at        timestamptz,

  constraint sync_update_requires_base_version
    check (operation <> 'update' or base_version is not null)
);

comment on column public.sync_operations.client_operation_id is
  'Idempotency key. Unique — replaying an operation must never duplicate a write.';

create index sync_operations_pending_idx
  on public.sync_operations (status, created_at)
  where status in ('pending', 'processing');

create index sync_operations_profile_idx
  on public.sync_operations (profile_id, created_at desc);

create trigger sync_operations_touch
  before update on public.sync_operations
  for each row execute function public.tg_set_updated_at();
