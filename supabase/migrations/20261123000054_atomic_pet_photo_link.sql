-- Store the sanitized object first, then link it and audit under the pet lock.
-- An unlinked upload can be removed by its uploader or a verified-record editor.
drop policy pet_photos_write on storage.objects;
create policy pet_photos_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'pet-photos' and public.is_active_staff()
    and owner_id = (select auth.uid())::text
    and name ~ '^[0-9a-f]{32}\.(jpeg|png)$'
  );

drop policy pet_photos_delete on storage.objects;
create policy pet_photos_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'pet-photos' and public.is_active_staff()
    and (owner_id = (select auth.uid())::text or public.has_capability('edit_verified_records'))
    and not exists (select 1 from public.pets p where p.photo_path = objects.name)
  );

create or replace function public.link_pet_photo(
  p_pet_id uuid,
  p_photo_path text
)
returns table (status text, updated_at timestamptz, previous_photo_path text)
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_previous text;
  v_updated timestamptz;
begin
  if not public.is_active_staff() then
    return query select 'forbidden', null::timestamptz, null::text;
    return;
  end if;

  select p.photo_path into v_previous from public.pets p
   where p.id = p_pet_id and p.archived_at is null for update;
  if not found then
    return query select 'not_found', null::timestamptz, null::text;
    return;
  end if;

  if (v_previous is not null or p_photo_path is null)
     and not public.has_capability('edit_verified_records') then
    return query select 'forbidden', null::timestamptz, null::text;
    return;
  end if;

  if p_photo_path is not null and not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'pet-photos' and o.name = p_photo_path
      and o.owner_id = auth.uid()::text
    for update
  ) then
    return query select 'not_found', null::timestamptz, null::text;
    return;
  end if;

  update public.pets p set photo_path = p_photo_path
    where p.id = p_pet_id returning p.updated_at into v_updated;
  perform public.record_audit(
    'pet.updated', 'pets', p_pet_id,
    case
      when p_photo_path is null then 'Identification photograph removed.'
      when v_previous is null then 'Identification photograph added.'
      else 'Identification photograph replaced.'
    end,
    jsonb_build_object('photoPath', v_previous), jsonb_build_object('photoPath', p_photo_path)
  );
  return query select 'linked', v_updated, v_previous;
exception when unique_violation then
  return query select 'conflict', null::timestamptz, null::text;
end;
$fn$;

revoke all on function public.link_pet_photo(uuid, text) from public, anon;
grant execute on function public.link_pet_photo(uuid, text) to authenticated;
