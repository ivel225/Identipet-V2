-- ===========================================================================
-- The rest of Cagayan de Oro's barangays.
--
-- Migration 006 seeded four — Carmen, Lapasan, Macasandig, Kauswagan — as the
-- pilot scope, and said adding the rest was "an insert, not a schema change".
-- This is that insert. The city has 80 barangays: 40 named and 40 numbered
-- (Barangay 1 through Barangay 40) in the urban core.
--
-- ## Read this before the pilot: the list needs checking against the PSGC
--
-- The names below were compiled without access to the Philippine Statistics
-- Authority's register from this environment. **Check them against the PSGC
-- barangay list, or the city government's own, before anybody registers a
-- household.** A misspelling or an omission here becomes a household filed
-- under the wrong barangay, or a barangay staff cannot find in the dropdown.
--
-- That risk is accepted rather than hidden, and it is a different order of risk
-- from inventing boundary GEOMETRY, which is why this migration exists and the
-- polygons still do not. A wrong name is visible to any local user the first
-- time they open the filter; a wrong polygon looks authoritative and silently
-- refuses a household on the wrong side of a line nobody can see.
--
-- `pnpm check:barangays` compares this list against an authoritative file and
-- reports what differs, so correcting it is one command rather than an audit.
--
-- ## Codes are NOT PSGC codes
--
-- `CDO-<NAME>` and `CDO-BRGY-<NN>`, derived from the names. PSGC assigns real
-- ten-digit codes and they are not reproduced here, because a plausible-looking
-- identifier that is wrong is worse than an obviously local one: somebody would
-- eventually join on it. If PSGC codes are loaded later they belong in a new
-- column beside these, not in place of them.
--
-- ## Nothing is deactivated
--
-- Migration 006's insert is left as it is and this adds to it. The parity test
-- reads BOTH files, so the fixture list and the schema still have to agree.
-- `is_within_pilot_area()` continues to fail closed: eighty barangays with no
-- geometry is still no geometry.
-- ===========================================================================

insert into public.barangays (id, code, name, active)
values
  ('b1000000-0000-4000-8000-000000000005', 'CDO-AGUSAN', 'Barangay Agusan', true),
  ('b1000000-0000-4000-8000-000000000006', 'CDO-BAIKINGON', 'Barangay Baikingon', true),
  ('b1000000-0000-4000-8000-000000000007', 'CDO-BALUBAL', 'Barangay Balubal', true),
  ('b1000000-0000-4000-8000-000000000008', 'CDO-BALULANG', 'Barangay Balulang', true),
  ('b1000000-0000-4000-8000-000000000009', 'CDO-BAYABAS', 'Barangay Bayabas', true),
  ('b1000000-0000-4000-8000-000000000010', 'CDO-BAYANGA', 'Barangay Bayanga', true),
  ('b1000000-0000-4000-8000-000000000011', 'CDO-BESIGAN', 'Barangay Besigan', true),
  ('b1000000-0000-4000-8000-000000000012', 'CDO-BONBON', 'Barangay Bonbon', true),
  ('b1000000-0000-4000-8000-000000000013', 'CDO-BUGO', 'Barangay Bugo', true),
  ('b1000000-0000-4000-8000-000000000014', 'CDO-BULUA', 'Barangay Bulua', true),
  ('b1000000-0000-4000-8000-000000000015', 'CDO-CAMAMAN-AN', 'Barangay Camaman-an', true),
  ('b1000000-0000-4000-8000-000000000016', 'CDO-CANITO-AN', 'Barangay Canito-an', true),
  ('b1000000-0000-4000-8000-000000000017', 'CDO-CONSOLACION', 'Barangay Consolacion', true),
  ('b1000000-0000-4000-8000-000000000018', 'CDO-CUGMAN', 'Barangay Cugman', true),
  ('b1000000-0000-4000-8000-000000000019', 'CDO-DANSOLIHON', 'Barangay Dansolihon', true),
  ('b1000000-0000-4000-8000-000000000020', 'CDO-FS-CATANICO', 'Barangay F. S. Catanico', true),
  ('b1000000-0000-4000-8000-000000000021', 'CDO-GUSA', 'Barangay Gusa', true),
  ('b1000000-0000-4000-8000-000000000022', 'CDO-INDAHAG', 'Barangay Indahag', true),
  ('b1000000-0000-4000-8000-000000000023', 'CDO-IPONAN', 'Barangay Iponan', true),
  ('b1000000-0000-4000-8000-000000000024', 'CDO-LUMBIA', 'Barangay Lumbia', true),
  ('b1000000-0000-4000-8000-000000000025', 'CDO-MACABALAN', 'Barangay Macabalan', true),
  ('b1000000-0000-4000-8000-000000000026', 'CDO-MAMBUAYA', 'Barangay Mambuaya', true),
  ('b1000000-0000-4000-8000-000000000027', 'CDO-NAZARETH', 'Barangay Nazareth', true),
  ('b1000000-0000-4000-8000-000000000028', 'CDO-PAGALUNGAN', 'Barangay Pagalungan', true),
  ('b1000000-0000-4000-8000-000000000029', 'CDO-PAGATPAT', 'Barangay Pagatpat', true),
  ('b1000000-0000-4000-8000-000000000030', 'CDO-PATAG', 'Barangay Patag', true),
  ('b1000000-0000-4000-8000-000000000031', 'CDO-PIGSAG-AN', 'Barangay Pigsag-an', true),
  ('b1000000-0000-4000-8000-000000000032', 'CDO-PUERTO', 'Barangay Puerto', true),
  ('b1000000-0000-4000-8000-000000000033', 'CDO-PUNTOD', 'Barangay Puntod', true),
  ('b1000000-0000-4000-8000-000000000034', 'CDO-SAN-SIMON', 'Barangay San Simon', true),
  ('b1000000-0000-4000-8000-000000000035', 'CDO-TABLON', 'Barangay Tablon', true),
  ('b1000000-0000-4000-8000-000000000036', 'CDO-TAGLIMAO', 'Barangay Taglimao', true),
  ('b1000000-0000-4000-8000-000000000037', 'CDO-TAGPANGI', 'Barangay Tagpangi', true),
  ('b1000000-0000-4000-8000-000000000038', 'CDO-TIGNAPOLOAN', 'Barangay Tignapoloan', true),
  ('b1000000-0000-4000-8000-000000000039', 'CDO-TUBURAN', 'Barangay Tuburan', true),
  ('b1000000-0000-4000-8000-000000000040', 'CDO-TUMPAGON', 'Barangay Tumpagon', true),
  ('b1000000-0000-4000-8000-000000000041', 'CDO-BRGY-01', 'Barangay 1', true),
  ('b1000000-0000-4000-8000-000000000042', 'CDO-BRGY-02', 'Barangay 2', true),
  ('b1000000-0000-4000-8000-000000000043', 'CDO-BRGY-03', 'Barangay 3', true),
  ('b1000000-0000-4000-8000-000000000044', 'CDO-BRGY-04', 'Barangay 4', true),
  ('b1000000-0000-4000-8000-000000000045', 'CDO-BRGY-05', 'Barangay 5', true),
  ('b1000000-0000-4000-8000-000000000046', 'CDO-BRGY-06', 'Barangay 6', true),
  ('b1000000-0000-4000-8000-000000000047', 'CDO-BRGY-07', 'Barangay 7', true),
  ('b1000000-0000-4000-8000-000000000048', 'CDO-BRGY-08', 'Barangay 8', true),
  ('b1000000-0000-4000-8000-000000000049', 'CDO-BRGY-09', 'Barangay 9', true),
  ('b1000000-0000-4000-8000-000000000050', 'CDO-BRGY-10', 'Barangay 10', true),
  ('b1000000-0000-4000-8000-000000000051', 'CDO-BRGY-11', 'Barangay 11', true),
  ('b1000000-0000-4000-8000-000000000052', 'CDO-BRGY-12', 'Barangay 12', true),
  ('b1000000-0000-4000-8000-000000000053', 'CDO-BRGY-13', 'Barangay 13', true),
  ('b1000000-0000-4000-8000-000000000054', 'CDO-BRGY-14', 'Barangay 14', true),
  ('b1000000-0000-4000-8000-000000000055', 'CDO-BRGY-15', 'Barangay 15', true),
  ('b1000000-0000-4000-8000-000000000056', 'CDO-BRGY-16', 'Barangay 16', true),
  ('b1000000-0000-4000-8000-000000000057', 'CDO-BRGY-17', 'Barangay 17', true),
  ('b1000000-0000-4000-8000-000000000058', 'CDO-BRGY-18', 'Barangay 18', true),
  ('b1000000-0000-4000-8000-000000000059', 'CDO-BRGY-19', 'Barangay 19', true),
  ('b1000000-0000-4000-8000-000000000060', 'CDO-BRGY-20', 'Barangay 20', true),
  ('b1000000-0000-4000-8000-000000000061', 'CDO-BRGY-21', 'Barangay 21', true),
  ('b1000000-0000-4000-8000-000000000062', 'CDO-BRGY-22', 'Barangay 22', true),
  ('b1000000-0000-4000-8000-000000000063', 'CDO-BRGY-23', 'Barangay 23', true),
  ('b1000000-0000-4000-8000-000000000064', 'CDO-BRGY-24', 'Barangay 24', true),
  ('b1000000-0000-4000-8000-000000000065', 'CDO-BRGY-25', 'Barangay 25', true),
  ('b1000000-0000-4000-8000-000000000066', 'CDO-BRGY-26', 'Barangay 26', true),
  ('b1000000-0000-4000-8000-000000000067', 'CDO-BRGY-27', 'Barangay 27', true),
  ('b1000000-0000-4000-8000-000000000068', 'CDO-BRGY-28', 'Barangay 28', true),
  ('b1000000-0000-4000-8000-000000000069', 'CDO-BRGY-29', 'Barangay 29', true),
  ('b1000000-0000-4000-8000-000000000070', 'CDO-BRGY-30', 'Barangay 30', true),
  ('b1000000-0000-4000-8000-000000000071', 'CDO-BRGY-31', 'Barangay 31', true),
  ('b1000000-0000-4000-8000-000000000072', 'CDO-BRGY-32', 'Barangay 32', true),
  ('b1000000-0000-4000-8000-000000000073', 'CDO-BRGY-33', 'Barangay 33', true),
  ('b1000000-0000-4000-8000-000000000074', 'CDO-BRGY-34', 'Barangay 34', true),
  ('b1000000-0000-4000-8000-000000000075', 'CDO-BRGY-35', 'Barangay 35', true),
  ('b1000000-0000-4000-8000-000000000076', 'CDO-BRGY-36', 'Barangay 36', true),
  ('b1000000-0000-4000-8000-000000000077', 'CDO-BRGY-37', 'Barangay 37', true),
  ('b1000000-0000-4000-8000-000000000078', 'CDO-BRGY-38', 'Barangay 38', true),
  ('b1000000-0000-4000-8000-000000000079', 'CDO-BRGY-39', 'Barangay 39', true),
  ('b1000000-0000-4000-8000-000000000080', 'CDO-BRGY-40', 'Barangay 40', true)

on conflict (code) do update
  set name   = excluded.name,
      active = excluded.active;

/*
  And this list is now the authoritative one.

  Migration 006 ends with the same statement over its four codes — "a barangay
  dropped from the pilot is deactivated, never deleted", because owner records
  point at it and removing the row would make historical registrations
  unexplainable. That guard ran before this insert and deactivated everything
  else, which was correct when four was the whole list.

  Repeating it here with all eighty is what keeps the invariant true after this
  migration rather than leaving 006's four as the last word. `pnpm test` reads
  the guard from the LATEST migration and compares it against every seeded
  code, so a barangay added to the insert and forgotten here fails the parity
  test instead of quietly arriving deactivated.
*/
update public.barangays
   set active = false
 where code not in (
   'CDO-CARMEN', 'CDO-LAPASAN', 'CDO-MACASANDIG', 'CDO-KAUSWAGAN',
   'CDO-AGUSAN', 'CDO-BAIKINGON', 'CDO-BALUBAL', 'CDO-BALULANG',
   'CDO-BAYABAS', 'CDO-BAYANGA', 'CDO-BESIGAN', 'CDO-BONBON',
   'CDO-BUGO', 'CDO-BULUA', 'CDO-CAMAMAN-AN', 'CDO-CANITO-AN',
   'CDO-CONSOLACION', 'CDO-CUGMAN', 'CDO-DANSOLIHON', 'CDO-FS-CATANICO',
   'CDO-GUSA', 'CDO-INDAHAG', 'CDO-IPONAN', 'CDO-LUMBIA',
   'CDO-MACABALAN', 'CDO-MAMBUAYA', 'CDO-NAZARETH', 'CDO-PAGALUNGAN',
   'CDO-PAGATPAT', 'CDO-PATAG', 'CDO-PIGSAG-AN', 'CDO-PUERTO',
   'CDO-PUNTOD', 'CDO-SAN-SIMON', 'CDO-TABLON', 'CDO-TAGLIMAO',
   'CDO-TAGPANGI', 'CDO-TIGNAPOLOAN', 'CDO-TUBURAN', 'CDO-TUMPAGON',
   'CDO-BRGY-01', 'CDO-BRGY-02', 'CDO-BRGY-03', 'CDO-BRGY-04',
   'CDO-BRGY-05', 'CDO-BRGY-06', 'CDO-BRGY-07', 'CDO-BRGY-08',
   'CDO-BRGY-09', 'CDO-BRGY-10', 'CDO-BRGY-11', 'CDO-BRGY-12',
   'CDO-BRGY-13', 'CDO-BRGY-14', 'CDO-BRGY-15', 'CDO-BRGY-16',
   'CDO-BRGY-17', 'CDO-BRGY-18', 'CDO-BRGY-19', 'CDO-BRGY-20',
   'CDO-BRGY-21', 'CDO-BRGY-22', 'CDO-BRGY-23', 'CDO-BRGY-24',
   'CDO-BRGY-25', 'CDO-BRGY-26', 'CDO-BRGY-27', 'CDO-BRGY-28',
   'CDO-BRGY-29', 'CDO-BRGY-30', 'CDO-BRGY-31', 'CDO-BRGY-32',
   'CDO-BRGY-33', 'CDO-BRGY-34', 'CDO-BRGY-35', 'CDO-BRGY-36',
   'CDO-BRGY-37', 'CDO-BRGY-38', 'CDO-BRGY-39', 'CDO-BRGY-40'
 );
