-- ===========================================================================
-- Telling a revoked device apart from one the register has never heard of.
-- ===========================================================================
--
-- `device_is_trusted` answers one bit, deliberately: FALSE for unknown,
-- someone else's, revoked and expired alike. That is the right shape for the
-- gate — a device that is not trusted is nobody, whatever the reason.
--
-- It is the wrong shape for what the sign-in page SAYS. The shell had only
-- that bit and the presence of a device cookie to work from, so it told every
-- signed-out browser holding a cookie that "an administrator revoked it". That
-- sentence is a claim about a person's actions, and it was being made on
-- evidence that could not support it: a lapsed session, a cookie from another
-- environment, or a local database that was reset out from under a browser all
-- produced it. Somebody reading that goes looking for the administrator who
-- cut them off, and there wasn't one.
--
-- So: a second function that reports WHICH of the four it is. It answers only
-- about the caller's OWN devices — a row belonging to somebody else reads as
-- `unknown`, exactly as it does through `device_is_trusted` — so it tells a
-- caller nothing they could not already establish about their own browser.
--
-- It grants nothing. Trust is still decided by `device_is_trusted`, which is
-- unchanged; this only decides what the page is allowed to claim.

create or replace function public.device_state(p_device uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  select coalesce(
    (
      select case
               when d.revoked_at is not null then 'revoked'
               when d.expires_at is not null and d.expires_at <= now() then 'expired'
               else 'trusted'
             end
        from public.trusted_devices d
       where d.id = p_device
         and d.profile_id = auth.uid()
    ),
    'unknown'
  );
$fn$;

comment on function public.device_state is
  'Which state one of the CALLER''S OWN devices is in: trusted, revoked, expired, or unknown. For what the interface may say about a sign-out. Trust itself is decided by device_is_trusted, not by this.';

revoke all on function public.device_state(uuid) from public, anon;
grant execute on function public.device_state(uuid) to authenticated;
