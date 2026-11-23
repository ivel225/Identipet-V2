-- PostgreSQL requires this enum addition to commit before the ingest migration uses it.
alter type public.scan_result add value if not exists 'unresolved';
