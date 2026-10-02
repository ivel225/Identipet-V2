-- ===========================================================================
-- Local development seed.
--
-- Applied automatically by `npx supabase db reset`. LOCAL ONLY — it creates
-- sign-in credentials, and it must never be run against anything that is not a
-- disposable database on somebody's laptop.
--
-- The brief forbids real personal data, so every household here is invented.
-- The addresses are real Cagayan de Oro streets because a register full of
-- "123 Test Street" hides exactly the problems a pilot needs to surface —
-- names with accents, streets that wrap a list row, numbers formatted the way
-- the Philippines writes them.
--
-- ## Why passwords appear in this file
--
-- The brief says: use `auth.users` for credentials and never create a password
-- column. That is honoured — these are written through
-- `auth.users.encrypted_password` as bcrypt digests produced by `crypt()`, the
-- same column Supabase Auth writes. What is in the repository is the
-- PLAINTEXT of four throwaway local accounts, which is a development
-- convenience, not a secret: they exist only in a container that
-- `supabase db reset` destroys, and they grant nothing anywhere else.
-- ===========================================================================

-- The four staff accounts. Password for all of them: identipet-local
/*
  The empty strings are not padding.

  GoTrue scans `confirmation_token`, `recovery_token`, the two email-change
  token columns and `reauthentication_token` into non-nullable Go strings.
  Leaving them NULL — which is what a hand-written insert naturally does — makes
  every sign-in fail with

    Database error querying schema

  and a 500 from /token, while the row looks perfectly correct in psql. The
  actual cause is only visible in the auth container's log:

    Scan error on column index 3, name "confirmation_token":
    converting NULL to string is unsupported

  Supabase Auth writes '' rather than NULL in these columns, so seeding by hand
  has to do the same.
*/
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, created_at, updated_at,
  raw_app_meta_data, raw_user_meta_data,
  confirmation_token, recovery_token,
  email_change_token_new, email_change, email_change_token_current,
  reauthentication_token
)
select
  v.id,
  '00000000-0000-0000-0000-000000000000',
  'authenticated',
  'authenticated',
  v.email,
  extensions.crypt('identipet-local', extensions.gen_salt('bf')),
  now(), now(), now(),
  '{"provider":"email","providers":["email"]}'::jsonb,
  jsonb_build_object('display_name', v.display_name),
  '', '', '', '', '', ''
from (values
  ('a0000000-0000-4000-8000-000000000001'::uuid, 'ana.reyes@cdo.local',      'Ana Reyes'),
  ('a0000000-0000-4000-8000-000000000002'::uuid, 'lito.santos@cdo.local',    'Dr. Lito Santos'),
  ('a0000000-0000-4000-8000-000000000003'::uuid, 'jonas.uy@cdo.local',       'Jonas Uy'),
  ('a0000000-0000-4000-8000-000000000004'::uuid, 'lorna.vergara@cdo.local',  'Lorna Vergara')
) as v(id, email, display_name)
on conflict (id) do nothing;

/*
  Supabase Auth needs an identity row per user or `signInWithPassword`
  succeeds and then returns a session with no identity attached. Easy to miss,
  because creating the auth.users row alone looks complete.
*/
insert into auth.identities (id, user_id, provider_id, identity_data, provider, created_at, updated_at)
select
  extensions.gen_random_uuid(),
  u.id,
  u.id::text,
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  'email',
  now(), now()
from auth.users u
where u.email like '%@cdo.local'
on conflict do nothing;

insert into public.profiles (id, display_name, role, active) values
  ('a0000000-0000-4000-8000-000000000001', 'Ana Reyes',      'administrator',    true),
  ('a0000000-0000-4000-8000-000000000002', 'Dr. Lito Santos', 'veterinary_staff', true),
  ('a0000000-0000-4000-8000-000000000003', 'Jonas Uy',       'field_personnel',  true),
  ('a0000000-0000-4000-8000-000000000004', 'Lorna Vergara',  'field_personnel',  true)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Households
-- ---------------------------------------------------------------------------
-- Five households, and every field on every one of them filled: a contact
-- number, an email address, a street, the barangay that street actually runs
-- through, and a consented household point that falls inside that barangay's
-- outline.
--
-- The points were taken from inside each barangay's polygon in the NAMRIA/PSA
-- boundary set the database already carries, so the location form's "outside
-- its barangay" warning stays quiet on seeded data. Anything it does flag is
-- then a real mismatch rather than noise the seed put there.
--
-- Every household is invented, as the brief requires — no real person's name,
-- number, address or coordinates appear here. The STREETS are real Cagayan de
-- Oro thoroughfares, because a register full of "123 Test Street" hides the
-- problems a pilot needs to surface.

insert into public.owners (
  id, first_name, middle_name, last_name, contact_number, email, address_line,
  barangay_id, registration_status,
  household_location, location_accuracy_m, location_source, location_consent_at,
  created_by, updated_by
) values
  ('c0000000-0000-4000-8000-000000000001', 'Carmela', 'B.', 'Aquino',
   '+63 917 555 0101', 'carmela.aquino@example.test', '12 Max Suniel Street',
   'b1000000-0000-4000-8000-000000000001', 'verified',
   public.make_household_point(124.608134, 8.458243), 8, 'device_gps', now(),
   'a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001'),

  ('c0000000-0000-4000-8000-000000000002', 'Imelda', 'D.', 'Ocampo',
   '+63 918 555 0142', 'imelda.ocampo@example.test', 'Zone 2, Kauswagan National Highway',
   'b1000000-0000-4000-8000-000000000004', 'verified',
   public.make_household_point(124.625153, 8.504846), 12, 'manual_pin', now(),
   'a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003'),

  ('c0000000-0000-4000-8000-000000000003', 'Teodoro', 'M.', 'Bautista',
   '+63 906 555 0177', 'teodoro.bautista@example.test', '88 Masterson Avenue',
   'b1000000-0000-4000-8000-000000000003', 'verified',
   public.make_household_point(124.633114, 8.450535), 10, 'device_gps', now(),
   'a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000001'),

  ('c0000000-0000-4000-8000-000000000004', 'Marivic', 'P.', 'Dagondon',
   '+63 921 555 0188', 'marivic.dagondon@example.test', 'Zone 3, Lapasan National Highway',
   'b1000000-0000-4000-8000-000000000002', 'verified',
   public.make_household_point(124.655050, 8.486215), 9, 'device_gps', now(),
   'a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000002'),

  ('c0000000-0000-4000-8000-000000000005', 'Rogelio', 'D.', 'Tagarda',
   '+63 935 555 0164', 'rogelio.tagarda@example.test', 'Zone 4, Claro M. Recto Avenue',
   'b1000000-0000-4000-8000-000000000021', 'verified',
   public.make_household_point(124.668584, 8.467988), 14, 'manual_pin', now(),
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Animals
-- ---------------------------------------------------------------------------
-- One animal per household, and nothing left blank: breed, sex, colour, date
-- of birth and a distinguishing mark on every one of them. The mark is the
-- field that matters most when a tag has failed and an animal has to be
-- identified by description alone, so a register that leaves it empty is not
-- exercising the thing it exists for.

insert into public.pets (
  id, owner_id, name, species, breed, sex, color, birth_date,
  distinguishing_marks, registration_status, created_by, updated_by
) values
  ('d0000000-0000-4000-8000-000000000001', 'c0000000-0000-4000-8000-000000000001',
   'Bantay', 'dog', 'Aspin', 'male', 'Brown and white', '2021-05-14',
   'Notched left ear', 'verified',
   'a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000001'),

  ('d0000000-0000-4000-8000-000000000002', 'c0000000-0000-4000-8000-000000000002',
   'Bruno', 'dog', 'Aspin', 'male', 'Tan', '2024-03-02',
   'White blaze on the chest', 'verified',
   'a0000000-0000-4000-8000-000000000003', 'a0000000-0000-4000-8000-000000000003'),

  ('d0000000-0000-4000-8000-000000000003', 'c0000000-0000-4000-8000-000000000003',
   'Kitty', 'cat', 'Persian', 'female', 'White', '2018-01-20',
   'Grey patch over the left eye', 'verified',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'),

  ('d0000000-0000-4000-8000-000000000004', 'c0000000-0000-4000-8000-000000000004',
   'Maya', 'cat', 'Puspin', 'female', 'Orange tabby', '2022-07-09',
   'White socks on both forepaws', 'verified',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'),

  ('d0000000-0000-4000-8000-000000000005', 'c0000000-0000-4000-8000-000000000005',
   'Tisoy', 'dog', 'Shih Tzu', 'male', 'Cream', '2020-11-23',
   'Black spot above the right hind paw', 'verified',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002')
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- One live tag
-- ---------------------------------------------------------------------------
-- The digest of the development token used by the fixture backend, so the same
-- test code resolves in both. The plaintext lives only in the app's dev-token
-- list; only this hash is stored, which is the point.
--
-- Hashed BARE, with no `identipet:v1:` prefix — that is what `hashTagToken()`
-- actually hashes (see apps/web/src/lib/tags/token.ts and how
-- `parseTagPayload` splits the scanned string before it reaches that
-- function). An earlier version of this file hashed the full prefixed
-- payload, which is a different digest: the row existed, matched no lookup
-- the application could ever perform, and every scan of this test code
-- reported "not recognised" against a live database. It was never caught
-- because no automated suite scans a real tag against a real digest — the
-- E2E suite runs on fixtures, and the SQL test suites use their own literal
-- hashes rather than this seed row. Found by actually signing in and scanning
-- it, which is the whole reason that exercise belongs in the deployment
-- checklist rather than being assumed.
insert into public.nfc_tags (id, pet_id, token_hash, status, issued_by, verified_at, verified_by)
values (
  'e0000000-0000-4000-8000-000000000001',
  'd0000000-0000-4000-8000-000000000001',
  encode(extensions.digest('a1b2c3d4e5f60718293a4b5c6d7e8f90', 'sha256'), 'hex'),
  'active',
  'a0000000-0000-4000-8000-000000000001',
  now(),
  'a0000000-0000-4000-8000-000000000001'
)
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Clinical history
-- ---------------------------------------------------------------------------
-- One Anti-Rabies record per animal, deliberately spread across the four
-- standings the interface can show: Bantay and Bruno current, Maya current
-- with months to run, Tisoy due soon, Kitty overdue. A register where every
-- animal is up to date proves nothing about the screens that exist to find
-- the ones that are not.

insert into public.vaccination_records (
  id, pet_id, vaccine_name, date_administered, next_due_date,
  administered_by, facility, created_by, updated_by
) values
  ('f0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001',
   'Anti-Rabies', current_date - interval '300 days', current_date + interval '65 days',
   'Dr. Lito Santos', 'City Veterinary Office',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'),

  ('f0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000003',
   'Anti-Rabies', current_date - interval '400 days', current_date - interval '35 days',
   'Dr. Lito Santos', 'City Veterinary Office',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'),

  ('f0000000-0000-4000-8000-000000000003', 'd0000000-0000-4000-8000-000000000002',
   'Anti-Rabies', current_date - interval '30 days', current_date + interval '335 days',
   'Dr. Lito Santos', 'City Veterinary Office',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'),

  ('f0000000-0000-4000-8000-000000000004', 'd0000000-0000-4000-8000-000000000004',
   'Anti-Rabies', current_date - interval '200 days', current_date + interval '165 days',
   'Dr. Lito Santos', 'City Veterinary Office',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002'),

  ('f0000000-0000-4000-8000-000000000005', 'd0000000-0000-4000-8000-000000000005',
   'Anti-Rabies', current_date - interval '340 days', current_date + interval '25 days',
   'Dr. Lito Santos', 'City Veterinary Office',
   'a0000000-0000-4000-8000-000000000002', 'a0000000-0000-4000-8000-000000000002')
on conflict (id) do nothing;

-- One resolved scan, so the dashboard and audit log are not empty on a first run.
insert into public.scan_events (occurred_at, tag_id, pet_id, actor_id, result, source)
values (
  now() - interval '2 hours',
  'e0000000-0000-4000-8000-000000000001',
  'd0000000-0000-4000-8000-000000000001',
  'a0000000-0000-4000-8000-000000000003',
  'known',
  'online'
);
