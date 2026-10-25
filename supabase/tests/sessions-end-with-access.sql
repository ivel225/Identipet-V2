-- ===========================================================================
-- When access is taken away, the sessions that carried it end (migration 051).
--
-- Proves:
--   * a device records the sign-in it was registered under, from the token,
--     whatever the client sends, and cannot change it afterwards;
--   * revoking a device ends exactly that sign-in;
--   * deactivating an account ends all of its sign-ins;
--   * an administrator can end all of a person's sign-ins, and nobody else
--     can; the inner function is not callable by accounts at all;
--   * scans called directly against the database meet a budget of their own.
--
-- One transaction, rolled back. Forbidden calls are caught errors, read as
-- their SQLSTATE.
-- ===========================================================================

begin;

set local client_min_messages = warning;

insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                        email_confirmed_at, created_at, updated_at)
select id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       email, 'x', now(), now(), now()
from (values
  ('11111111-1111-4111-8111-111111111111'::uuid, 'admin@sessions.local'),
  ('22222222-2222-4222-8222-222222222222'::uuid, 'vet@sessions.local'),
  ('33333333-3333-4333-8333-333333333333'::uuid, 'field@sessions.local')
) as v(id, email);

insert into public.profiles (id, display_name, role, active) values
  ('11111111-1111-4111-8111-111111111111', 'Ana Reyes', 'administrator',    true),
  ('22222222-2222-4222-8222-222222222222', 'Dr Santos', 'veterinary_staff', true),
  ('33333333-3333-4333-8333-333333333333', 'Jonas Uy',  'field_personnel',  true);

-- Sign-ins: the vet on a laptop (S1) and a phone (S2); the field officer twice.
insert into auth.sessions (id, user_id) values
  ('51111111-0000-4000-8000-000000000001', '22222222-2222-4222-8222-222222222222'),
  ('51111111-0000-4000-8000-000000000002', '22222222-2222-4222-8222-222222222222'),
  ('51111111-0000-4000-8000-000000000003', '33333333-3333-4333-8333-333333333333'),
  ('51111111-0000-4000-8000-000000000004', '33333333-3333-4333-8333-333333333333'),
  ('51111111-0000-4000-8000-000000000005', '11111111-1111-4111-8111-111111111111');

create temporary table results (
  persona  text,
  what     text,
  expected text,
  actual   text,
  passed   boolean generated always as (expected = actual) stored
) on commit drop;

/** Run as a signed-in user whose token belongs to sign-in `p_session`. */
create or replace function pg_temp.as_user(p_uid uuid, p_session uuid, p_sql text)
returns text
language plpgsql
as $$
declare
  v text;
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_uid, 'role', 'authenticated',
                                       'session_id', p_session)::text, true);
  perform set_config('request.jwt.claim.sub', p_uid::text, true);
  execute 'set local role authenticated';
  execute p_sql into v;
  execute 'reset role';
  return coalesce(v, 'NULL');
exception when others then
  execute 'reset role';
  return 'RAISED ' || sqlstate;
end $$;

do $$
declare
  admin uuid := '11111111-1111-4111-8111-111111111111';
  vet   uuid := '22222222-2222-4222-8222-222222222222';
  field uuid := '33333333-3333-4333-8333-333333333333';
  s1 uuid := '51111111-0000-4000-8000-000000000001';
  s2 uuid := '51111111-0000-4000-8000-000000000002';
  s3 uuid := '51111111-0000-4000-8000-000000000003';
  s5 uuid := '51111111-0000-4000-8000-000000000005';
  device uuid;
  i integer;
  last_result text;
begin
  -- Registration links the sign-in of the token that made it.
  device := pg_temp.as_user(vet, s1, format($q$insert into public.trusted_devices
      (profile_id, label) values (%L, 'Laptop') returning id$q$, vet))::uuid;

  -- Signing in again on the same laptop (session ...0006) records the device
  -- again, which links that later sign-in too.
  perform pg_temp.as_user(vet, '51111111-0000-4000-8000-000000000006', format(
    $q$update public.trusted_devices set last_seen_at = now() where id = %L returning 'seen'$q$, device));
  insert into auth.sessions (id, user_id)
  values ('51111111-0000-4000-8000-000000000006', vet);

  insert into results (persona, what, expected, actual) values
    ('veterinary_staff', 'the laptop is linked to both of its sign-ins', '2',
     (select count(*)::text from public.trusted_device_sessions where device_id = device)),
    ('veterinary_staff', 'cannot read the sign-in links', 'RAISED 42501',
     pg_temp.as_user(vet, s1, $q$select count(*)::text from public.trusted_device_sessions$q$)),
    ('veterinary_staff', 'cannot remove a sign-in link', 'RAISED 42501',
     pg_temp.as_user(vet, s1, $q$with d as (delete from public.trusted_device_sessions returning 1)
       select count(*)::text from d$q$)),
    ('veterinary_staff', 'cannot delete the device to escape its revocation', 'RAISED 42501',
     pg_temp.as_user(vet, s1, format($q$with d as (delete from public.trusted_devices
       where id = %L returning 1) select count(*)::text from d$q$, device)));

  /*
    Each action and the checks on it are separate statements: a statement
    sees the data as it was when it began, so a count in the same statement
    as the action would read the world before the action ran.
  */

  -- Revoking the device ends that sign-in and no other.
  insert into results (persona, what, expected, actual) values
    ('administrator', 'revoke the laptop', 'true',
     pg_temp.as_user(admin, s5, format($q$select public.revoke_device(%L, 'Laptop stolen')::text$q$, device)));
  insert into results (persona, what, expected, actual) values
    ('auth', 'both of the laptop''s sign-ins are gone', '0',
     (select count(*)::text from auth.sessions
       where id in (s1, '51111111-0000-4000-8000-000000000006'))),
    ('auth', 'the phone''s sign-in is untouched', '1',
     (select count(*)::text from auth.sessions where id = s2));

  -- A malformed token is charged to the scan budget like any other scan.
  perform pg_temp.as_user(field, s3,
    $q$select result::text from public.resolve_scan_token(repeat('x', 600))$q$);
  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'a malformed scan still spends the scan budget', '119',
     pg_temp.as_user(field, s3,
       $q$select remaining::text from public.rate_limit_consume('scan_backstop', 1, false)$q$));

  -- Ending all of a person's sign-ins is for user administrators only.
  insert into results (persona, what, expected, actual) values
    ('field_personnel', 'end the vet''s sign-ins', 'RAISED 42501',
     pg_temp.as_user(field, s3, format($q$select public.end_user_sessions(%L)::text$q$, vet))),
    ('field_personnel', 'call the inner session function directly', 'RAISED 42501',
     pg_temp.as_user(field, s3, format($q$select public.end_auth_sessions(%L, null)::text$q$, vet))),
    ('administrator', 'end every sign-in of the vet after a reset', '1',
     pg_temp.as_user(admin, s5, format($q$select public.end_user_sessions(%L)::text$q$, vet)));
  insert into results (persona, what, expected, actual) values
    ('auth', 'the vet has no sign-ins left', '0',
     (select count(*)::text from auth.sessions where user_id = vet)),
    -- Read as the administrator: the audit trail is not visible to the table owner.
    ('audit', 'the sign-out is on the record', '1',
     pg_temp.as_user(admin, s5, format($q$select count(*)::text from public.audit_events
       where action = 'user.signed_out_everywhere' and entity_id = %L$q$, vet)));

  -- Deactivation ends every sign-in of that account.
  insert into results (persona, what, expected, actual) values
    ('administrator', 'deactivate the field officer', '1',
     pg_temp.as_user(admin, s5, format($q$with u as (update public.profiles
       set active = false, deactivated_at = now(), deactivated_by = auth.uid()
       where id = %L returning 1) select count(*)::text from u$q$, field)));
  insert into results (persona, what, expected, actual) values
    ('auth', 'the field officer has no sign-ins left', '0',
     (select count(*)::text from auth.sessions where user_id = field)),
    ('auth', 'the administrator''s own sign-in is untouched', '1',
     (select count(*)::text from auth.sessions where id = s5));

  -- Direct scans meet the database's own budget.
  for i in 1..121 loop
    last_result := pg_temp.as_user(admin, s5,
      $q$select result::text from public.resolve_scan_token('no-such-tag')$q$);
    if i = 120 then
      insert into results (persona, what, expected, actual) values
        ('administrator', 'the 120th direct scan in a minute is still served', 'unknown', last_result);
    end if;
  end loop;
  insert into results (persona, what, expected, actual) values
    ('administrator', 'the 121st is refused', 'rate_limited', last_result),
    ('scan log', 'one refusal row for the window, not one per refusal', '1',
     (select count(*)::text from public.scan_events
       where actor_id = admin and result = 'rate_limited'));
  last_result := pg_temp.as_user(admin, s5,
    $q$select result::text from public.resolve_scan_token('no-such-tag')$q$);
  update results set actual = (select count(*)::text from public.scan_events
                                where actor_id = admin and result = 'rate_limited')
   where what = 'one refusal row for the window, not one per refusal';
end $$;

select persona, what, expected, actual, passed from results order by passed, persona, what;

do $$
declare
  n_total integer;
  n_failed integer;
begin
  select count(*), count(*) filter (where not passed) into n_total, n_failed from results;
  if n_total < 19 then
    raise exception 'only % probes ran; this suite is not being exercised', n_total;
  end if;
  if n_failed > 0 then
    raise exception '% of % probes FAILED — see the table above', n_failed, n_total;
  end if;
  raise notice 'All % probes behaved as specified.', n_total;
end $$;

rollback;
