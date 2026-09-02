-- ---------------------------------------------------------------------------
-- Private storage for identification photographs
-- ---------------------------------------------------------------------------
--
-- `public = false`, and that is the whole design. A public bucket hands out
-- URLs that work for whoever holds them, which makes the per-request check on
-- `/api/photos/[id]` decorative and keeps a link working long after the person
-- who obtained it was deactivated. Signed URLs have the same problem with a
-- clock attached, so the application never mints one either: every read goes
-- through the route, which re-checks the caller and streams the bytes.
--
-- ## Why a photograph is gated more weakly than a household point
--
-- Any active staff member may see a photo. A photograph is how an animal is
-- identified when its collar is gone, which is exactly the situation field
-- personnel are in — gating it behind `view_exact_location` would make the
-- register useless for the people doing the work.
--
-- That is safe ONLY because the coordinates are stripped from the bytes before
-- they are stored. A photo taken at the household carries the household's GPS
-- in its EXIF, so an unstripped photo served under this weaker bar would route
-- straight around the column-level revoke and the capability gate at once.
-- `sanitiseImage` is what stands between those two facts, which is why it is
-- unit-tested and mutation-checked rather than trusted.
--
-- ## MIME types and size, enforced twice
--
-- The application decides what a file is from its BYTES, never from the
-- filename or the Content-Type, both of which the caller supplies. These
-- bucket limits are a second, independent floor: if the route's validation
-- were ever bypassed or regressed, storage still refuses a 40MB file and
-- anything that is not declared as a JPEG or a PNG.

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pet-photos',
  'pet-photos',
  false,
  -- Mirrors MAX_IMAGE_BYTES in packages/domain/src/image-sanitise.ts.
  8 * 1024 * 1024,
  array['image/jpeg', 'image/png']
)
on conflict (id) do update
  set public             = false,
      file_size_limit    = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- No `comment on table storage.buckets` here, tempting as it is: that table
-- belongs to `supabase_storage_admin`, and a migration that tries to comment on
-- it fails outright as anyone else. The note lives above instead, where it
-- cannot break a deployment.

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
--
-- `storage.objects` already has row level security enabled by the Storage
-- extension; these add the pet-photos rules to it. Every one is scoped to the
-- bucket, so nothing here widens access to any other bucket a later release
-- might add.

drop policy if exists pet_photos_read on storage.objects;
create policy pet_photos_read on storage.objects
  for select to authenticated
  using (bucket_id = 'pet-photos' and public.is_active_staff());

/*
  Writing needs `edit_verified_records`, the same capability as amending any
  other verified field. A photograph is how an animal is identified, so
  replacing one is as consequential as changing its markings. Field personnel
  capture photos through the sync queue instead, where they land as drafts for
  somebody holding this capability to review.
*/
drop policy if exists pet_photos_write on storage.objects;
create policy pet_photos_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'pet-photos'
    and public.is_active_staff()
    and public.has_capability('edit_verified_records')
  );

/*
  Deleting is the only hard delete in the project, and deliberately so.
  Everything else is soft-archived because the audit trail references it; a
  superseded photograph of someone's animal is the one case where keeping the
  copy is the worse outcome. The audit entry recording the change survives.
*/
drop policy if exists pet_photos_delete on storage.objects;
create policy pet_photos_delete on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'pet-photos'
    and public.is_active_staff()
    and public.has_capability('edit_verified_records')
  );

/*
  No UPDATE policy, and its absence is the point.

  A replacement is a delete plus an insert under a NEW unguessable id, never an
  overwrite of the old path. That way a photo id someone noted down stops
  resolving the moment the photograph is replaced, instead of silently
  returning whatever picture now sits at that path.
*/
