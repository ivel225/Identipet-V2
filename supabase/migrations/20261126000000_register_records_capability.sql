-- PostgreSQL must commit the new enum value before it can be used by policies
-- or inserted into role_default_capabilities in migration 063.
alter type public.capability add value if not exists 'register_records';
