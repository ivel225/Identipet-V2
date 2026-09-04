-- ===========================================================================
-- Permission exceptions could not be recorded at all.
--
-- `profile_capability_grants.granted_by` is `not null` with no default, and
-- nothing ever supplied it. `upsertCapabilityGrant` sends profile_id,
-- capability, granted, reason and expires_at — so every insert against
-- PostgreSQL failed with
--
--   null value in column "granted_by" violates not-null constraint
--
-- and the screen said "That exception could not be recorded."
--
-- The brief asks for exceptional permissions to be represented as explicit
-- capabilities rather than by hiding controls. The table existed, the policies
-- existed, the screen existed, and the mechanism had never once worked against
-- the database it is meant to run on.
--
-- ## Why nothing caught it
--
-- The end-to-end suite runs on fixtures, where the same function writes an
-- object into an array and the column does not exist. Those tests grant and
-- revoke capabilities happily. `check:columns` is satisfied too — every column
-- the query NAMES does exist; the defect is a column it does not name.
--
-- Found by writing an end-to-end test that grants `export_reports` to somebody
-- who lacks `view_exact_location`, against PostgreSQL, in order to check that
-- the coordinate redaction holds for them. The grant never happened.
--
-- ## Why a trigger rather than a default, and rather than the application
--
-- The application must NOT send this. It is the answer to "who gave this
-- person export access", which is exactly the question an audit asks, and a
-- value the client supplies is a value the client chooses — a caller could
-- name somebody else as the granter and the record would agree.
--
-- `auth.uid()` cannot be chosen: it comes from the verified JWT. A DEFAULT
-- would cover the insert, but `upsertCapabilityGrant` is an UPSERT and a
-- default does not apply on the UPDATE path — a replaced exception would keep
-- naming whoever created the first one, while the audit log named somebody
-- else. A BEFORE INSERT OR UPDATE trigger covers both and cannot be bypassed
-- by a caller who simply includes the column.
-- ===========================================================================

create or replace function public.stamp_capability_grant_author()
returns trigger
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
begin
  /*
    Always overwritten, never merely defaulted. A row arriving WITH a
    granted_by is a caller trying to attribute the grant to somebody else, and
    the correct response is to ignore what they sent rather than to trust it.
  */
  new.granted_by := auth.uid();

  if new.granted_by is null then
    /*
      No authenticated caller. Refused loudly rather than left to the not-null
      constraint, because "null value in column granted_by" reads as a bug in
      the insert and this is a bug in WHO is inserting.
    */
    raise exception 'A permission exception must be recorded by a signed-in administrator.'
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end;
$$;

drop trigger if exists stamp_capability_grant_author on public.profile_capability_grants;

create trigger stamp_capability_grant_author
  before insert or update on public.profile_capability_grants
  for each row
  execute function public.stamp_capability_grant_author();

comment on function public.stamp_capability_grant_author is
  'Records the signed-in administrator as the author of a permission exception, from the JWT rather than from the request body.';
