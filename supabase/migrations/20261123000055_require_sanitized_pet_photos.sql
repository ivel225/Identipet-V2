-- Only the server publishes objects after sanitising the image.
-- Storage sets owner_id to null for service-role uploads. The server supplies
-- sanitizedUploader in user_metadata. The marker alone is not proof: an older
-- staff-owned object could already carry whatever metadata its uploader chose.
-- Keep unproven legacy objects private and require re-upload to publish them.
begin;

drop policy pet_photos_write on storage.objects;

drop policy pet_photos_read on storage.objects;
create policy pet_photos_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'pet-photos' and public.is_active_staff()
    and owner_id is null and user_metadata ->> 'sanitizedUploader' is not null
  );

drop policy pet_photos_delete on storage.objects;
create policy pet_photos_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'pet-photos' and public.is_active_staff()
    and owner_id is null and user_metadata ->> 'sanitizedUploader' is not null
    and (
      user_metadata ->> 'sanitizedUploader' = (select auth.uid())::text
      or public.has_capability('edit_verified_records')
    )
    and not exists (select 1 from public.pets p where p.photo_path = objects.name)
  );

-- Cover other writers too, including the older audited photo-path RPC and
-- direct pet writes by editors. Unrelated edits can keep a legacy photo path.
create or replace function public.require_sanitized_pet_photo()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
begin
  if new.photo_path is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.photo_path is not distinct from old.photo_path then
    return new;
  end if;
  if not exists (
    select 1 from storage.objects o
    where o.bucket_id = 'pet-photos' and o.name = new.photo_path
      and o.owner_id is null and o.user_metadata ->> 'sanitizedUploader' is not null
    for update
  ) then
    raise exception 'Pet photos must be published by the sanitising upload route.'
      using errcode = '23514';
  end if;
  return new;
end;
$fn$;

revoke all on function public.require_sanitized_pet_photo() from public, anon, authenticated;
create trigger require_sanitized_pet_photo
  before insert or update of photo_path on public.pets
  for each row execute function public.require_sanitized_pet_photo();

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
      and o.owner_id is null
      and o.user_metadata ->> 'sanitizedUploader' = auth.uid()::text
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

commit;
