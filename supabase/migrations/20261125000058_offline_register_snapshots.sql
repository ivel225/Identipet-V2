-- Each snapshot starts with one statement under the requesting staff member's
-- row policies. Building from separate offset queries can omit rows even when
-- every page reports the same count.
create function public.read_offline_register_source()
returns jsonb
language sql stable security invoker
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'owners', (select coalesce(jsonb_agg(to_jsonb(o) order by o.id), '[]'::jsonb)
      from (
        select a.id, a.version, a.first_name as "firstName", a.middle_name as "middleName",
               a.last_name as "lastName", a.full_name as "fullName", a.barangay_id as "barangayId",
               b.name as "barangayName", a.registration_status as "registrationStatus"
          from public.owners a left join public.barangays b on b.id = a.barangay_id
         where a.archived_at is null
      ) o),
    'pets', (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb)
      from (
        select id, version, owner_id as "ownerId", name, species, sex, breed, color,
               birth_date as "birthDate", distinguishing_marks as "distinguishingMarks",
               registration_status as "registrationStatus"
          from public.pets where archived_at is null
      ) p),
    'barangays', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'code', code, 'name', name)
                    order by id), '[]'::jsonb) from public.barangays),
    'tags', (select coalesce(jsonb_agg(jsonb_build_object('tokenHash', token_hash, 'label', label,
                'status', status, 'petId', pet_id) order by id), '[]'::jsonb)
        from public.nfc_tags where status in ('active', 'replaced', 'revoked')),
    'vaccinations', (select coalesce(jsonb_agg(jsonb_build_object('petId', v.pet_id,
                'vaccineName', v.vaccine_name, 'dateAdministered', v.date_administered,
                'nextDueDate', v.next_due_date, 'archivedAt', null) order by v.id), '[]'::jsonb)
        from public.vaccination_records v join public.pets p on p.id = v.pet_id
       where v.archived_at is null and p.archived_at is null)
  )
  where public.is_active_staff();
$fn$;
revoke all on function public.read_offline_register_source() from public, anon;
grant execute on function public.read_offline_register_source() to authenticated;

-- The encoded parts are committed together. An instance never regenerates a
-- continuation. The table is private and writes and reads are scoped by auth.uid().
create table public.offline_register_snapshots (
  id uuid primary key,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  expires_at timestamptz not null,
  parts text[] not null
);
create index offline_register_snapshots_profile_idx
  on public.offline_register_snapshots (profile_id, expires_at);
create index offline_register_snapshots_expiry_idx on public.offline_register_snapshots (expires_at);
alter table public.offline_register_snapshots enable row level security;
create policy offline_register_snapshots_deny on public.offline_register_snapshots
  for all to authenticated using (false) with check (false);
revoke all on table public.offline_register_snapshots from public, anon, authenticated;

create function public.save_offline_register_snapshot(p_snapshot_id uuid, p_parts text[])
returns void
language plpgsql security definer
set search_path = public, pg_temp
as $fn$
declare
  v_profile uuid := auth.uid();
  v_now timestamptz := statement_timestamp();
begin
  if v_profile is null or not public.is_active_staff() then
    raise exception 'Active staff required' using errcode = '42501';
  end if;

  if p_snapshot_id is null or p_parts is null or cardinality(p_parts) not between 1 and 200
    or array_ndims(p_parts) is distinct from 1 or array_lower(p_parts, 1) is distinct from 1
    or exists (select 1 from unnest(p_parts) item where item is null or octet_length(item) > 3000000)
  then
    raise exception 'Invalid offline register parts' using errcode = '22023';
  end if;

  -- A read may be in progress on another phone. Keep several independent
  -- sessions per account, serializing publishes to bound stored copies.
  perform pg_advisory_xact_lock(hashtextextended('identipet.offline-register:' || v_profile::text, 0));
  delete from public.offline_register_snapshots where expires_at <= v_now;
  delete from public.offline_register_snapshots
    where id in (
      select id from public.offline_register_snapshots where profile_id = v_profile
      order by expires_at desc, id desc offset 3
    );

  insert into public.offline_register_snapshots (id, profile_id, expires_at, parts)
    values (p_snapshot_id, v_profile, v_now + interval '10 minutes', p_parts);
end;
$fn$;
revoke all on function public.save_offline_register_snapshot(uuid, text[]) from public, anon;
grant execute on function public.save_offline_register_snapshot(uuid, text[]) to authenticated;

create function public.read_offline_register_part(p_snapshot_id uuid, p_part integer)
returns jsonb
language sql stable security definer
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object('body', parts[p_part])
    from public.offline_register_snapshots
   where id = p_snapshot_id and profile_id = auth.uid()
     and expires_at > statement_timestamp() and public.is_active_staff();
$fn$;
revoke all on function public.read_offline_register_part(uuid, integer) from public, anon;
grant execute on function public.read_offline_register_part(uuid, integer) to authenticated;
