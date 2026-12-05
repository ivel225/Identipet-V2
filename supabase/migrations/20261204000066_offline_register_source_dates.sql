-- Each snapshot starts with one statement under the requesting staff member's
-- row policies. Building from separate offset queries can omit rows even when
-- every page reports the same count.
-- `or replace` so an interrupted manual apply can simply be run again.
create or replace function public.read_offline_register_source_dated()
returns jsonb
language sql stable security invoker
set search_path = public, pg_temp
as $fn$
  select jsonb_build_object(
    'owners', (select coalesce(jsonb_agg(to_jsonb(o) order by o.id), '[]'::jsonb)
      from (
        select a.id, a.version, a.first_name as "firstName", a.middle_name as "middleName",
               a.last_name as "lastName", a.full_name as "fullName", a.barangay_id as "barangayId",
               b.name as "barangayName", a.registration_status as "registrationStatus", a.created_at as "createdAt"
          from public.owners a left join public.barangays b on b.id = a.barangay_id
         where a.archived_at is null
      ) o),
    'pets', (select coalesce(jsonb_agg(to_jsonb(p) order by p.id), '[]'::jsonb)
      from (
        select id, version, owner_id as "ownerId", name, species, sex, breed, color,
               birth_date as "birthDate", distinguishing_marks as "distinguishingMarks",
               registration_status as "registrationStatus", created_at as "createdAt"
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
revoke all on function public.read_offline_register_source_dated() from public, anon;
grant execute on function public.read_offline_register_source_dated() to authenticated;

