begin;

/*
  The private storage object and the pet row are deliberately separate: storage
  cannot participate in a PostgreSQL transaction. The row pointer and the
  event explaining that pointer CAN, though. A failed audit must therefore
  leave the old photo path intact, after which the route removes only the new
  unreferenced object it uploaded.
*/
create or replace function public.set_pet_photo_path_audited(
  p_pet_id uuid,
  p_photo_path text,
  p_action text,
  p_reason text,
  p_before jsonb,
  p_after jsonb
)
returns boolean
language plpgsql
security invoker
set search_path = public, pg_temp
as $fn$
begin
  update public.pets
     set photo_path = p_photo_path
   where id = p_pet_id
     and archived_at is null;

  if not found then
    return false;
  end if;

  perform public.record_audit(p_action, 'pets', p_pet_id, p_reason, p_before, p_after);
  return true;
end;
$fn$;

revoke all on function public.set_pet_photo_path_audited(uuid, text, text, text, jsonb, jsonb)
  from public, anon;
grant execute on function public.set_pet_photo_path_audited(uuid, text, text, text, jsonb, jsonb)
  to authenticated;

commit;
