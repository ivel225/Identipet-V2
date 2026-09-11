-- ============================================================================
-- IdentiPet — Migration 032
-- Default-deny privileges for future public-schema objects.
--
-- Supabase grants broad privileges to authenticated by default. RLS protects a
-- table only after it is explicitly enabled, so a newly added table can be
-- exposed between its CREATE statement and its policy migration. Revoke the
-- defaults as well as the currently inherited PUBLIC function grants: a new
-- object must now receive an intentional grant in the migration that creates
-- it, or it is unusable rather than exposed.
-- ============================================================================

-- Do NOT revoke existing authenticated table grants here. Several current
-- RLS-backed tables deliberately use them; removing them would be a breaking
-- change rather than a default-privilege hardening. Future tables, sequences
-- and functions instead fail closed until their migration opts the right role
-- in. PUBLIC includes anon, so function execution has one unambiguous,
-- explicit grant path too.
alter default privileges in schema public revoke all on tables    from public;
alter default privileges in schema public revoke all on sequences from public;
alter default privileges in schema public revoke all on functions from public;
alter default privileges in schema public revoke all on tables    from authenticated;
alter default privileges in schema public revoke all on sequences from authenticated;
