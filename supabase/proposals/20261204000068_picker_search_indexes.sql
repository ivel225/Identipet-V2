-- PROPOSAL: benchmarked locally only. Requires deployment approval and a backup.
-- Ordinary CREATE INDEX takes write-blocking locks while each index is built.
-- Existing pg_trgm name indexes are retained; these cover the other OR terms.
create extension if not exists pg_trgm with schema extensions;

create index if not exists owners_picker_recent_idx on public.owners (created_at desc, id) where archived_at is null;
create index if not exists pets_picker_recent_idx on public.pets (created_at desc, id) where archived_at is null;
create index if not exists owners_picker_name_idx on public.owners (full_name, id) where archived_at is null;
create index if not exists pets_picker_name_idx on public.pets (name, id) where archived_at is null;
create index if not exists owners_picker_contact_trgm_idx on public.owners using gin (contact_number extensions.gin_trgm_ops) where archived_at is null;
create index if not exists owners_picker_address_trgm_idx on public.owners using gin (address_line extensions.gin_trgm_ops) where archived_at is null;
create index if not exists pets_picker_breed_trgm_idx on public.pets using gin (breed extensions.gin_trgm_ops) where archived_at is null;
create index if not exists pets_picker_color_trgm_idx on public.pets using gin (color extensions.gin_trgm_ops) where archived_at is null;
create index if not exists pets_picker_marks_trgm_idx on public.pets using gin (distinguishing_marks extensions.gin_trgm_ops) where archived_at is null;
