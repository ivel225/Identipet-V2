import type {
  Barangay,
  NfcTag,
  Owner,
  Pet,
  Profile,
  ScanEvent,
  VaccinationRecord,
} from "@identipet/domain";

/**
 * Deterministic local fixtures.
 *
 * Every person here is invented. No real names, numbers, addresses or email
 * addresses appear anywhere in this file, per the project's no-real-personal-
 * data rule. Phone numbers use the reserved 555 range and emails use the
 * reserved example.test domain so nothing can route to a real recipient.
 *
 * This module exists only until the local Supabase stack is running. The same
 * shapes come back from the database, so screens built against it do not
 * change when the data source is swapped.
 */

export const BARANGAYS: Barangay[] = [
  // Real barangays of Cagayan de Oro City, the pilot area. The HOUSEHOLDS
  // below are invented; the barangays are not, so that filters, reports and
  // the map are exercised against the names staff will actually see.
  { id: "b1000000-0000-4000-8000-000000000001", code: "CDO-CARMEN", name: "Barangay Carmen" },
  { id: "b1000000-0000-4000-8000-000000000002", code: "CDO-LAPASAN", name: "Barangay Lapasan" },
  {
    id: "b1000000-0000-4000-8000-000000000003",
    code: "CDO-MACASANDIG",
    name: "Barangay Macasandig",
  },
  { id: "b1000000-0000-4000-8000-000000000004", code: "CDO-KAUSWAGAN", name: "Barangay Kauswagan" },

  /*
    The rest of the city, from migration 020.

    All eighty: forty named and forty numbered. The four above came first
    because they were the pilot scope; the order is kept so their ids do not
    move, and `reference-data-parity.test.ts` reads both migrations so this
    list and the schema cannot drift apart.

    The names still need checking against the PSGC register — see the header of
    migration 020, which says why that risk was accepted here and why the
    boundary polygons were not invented on the same reasoning.
  */
  { id: "b1000000-0000-4000-8000-000000000005", code: "CDO-AGUSAN", name: "Barangay Agusan" },
  { id: "b1000000-0000-4000-8000-000000000006", code: "CDO-BAIKINGON", name: "Barangay Baikingon" },
  { id: "b1000000-0000-4000-8000-000000000007", code: "CDO-BALUBAL", name: "Barangay Balubal" },
  { id: "b1000000-0000-4000-8000-000000000008", code: "CDO-BALULANG", name: "Barangay Balulang" },
  { id: "b1000000-0000-4000-8000-000000000009", code: "CDO-BAYABAS", name: "Barangay Bayabas" },
  { id: "b1000000-0000-4000-8000-000000000010", code: "CDO-BAYANGA", name: "Barangay Bayanga" },
  { id: "b1000000-0000-4000-8000-000000000011", code: "CDO-BESIGAN", name: "Barangay Besigan" },
  { id: "b1000000-0000-4000-8000-000000000012", code: "CDO-BONBON", name: "Barangay Bonbon" },
  { id: "b1000000-0000-4000-8000-000000000013", code: "CDO-BUGO", name: "Barangay Bugo" },
  { id: "b1000000-0000-4000-8000-000000000014", code: "CDO-BULUA", name: "Barangay Bulua" },
  {
    id: "b1000000-0000-4000-8000-000000000015",
    code: "CDO-CAMAMAN-AN",
    name: "Barangay Camaman-an",
  },
  { id: "b1000000-0000-4000-8000-000000000016", code: "CDO-CANITO-AN", name: "Barangay Canito-an" },
  {
    id: "b1000000-0000-4000-8000-000000000017",
    code: "CDO-CONSOLACION",
    name: "Barangay Consolacion",
  },
  { id: "b1000000-0000-4000-8000-000000000018", code: "CDO-CUGMAN", name: "Barangay Cugman" },
  {
    id: "b1000000-0000-4000-8000-000000000019",
    code: "CDO-DANSOLIHON",
    name: "Barangay Dansolihon",
  },
  {
    id: "b1000000-0000-4000-8000-000000000020",
    code: "CDO-FS-CATANICO",
    name: "Barangay F. S. Catanico",
  },
  { id: "b1000000-0000-4000-8000-000000000021", code: "CDO-GUSA", name: "Barangay Gusa" },
  { id: "b1000000-0000-4000-8000-000000000022", code: "CDO-INDAHAG", name: "Barangay Indahag" },
  { id: "b1000000-0000-4000-8000-000000000023", code: "CDO-IPONAN", name: "Barangay Iponan" },
  { id: "b1000000-0000-4000-8000-000000000024", code: "CDO-LUMBIA", name: "Barangay Lumbia" },
  { id: "b1000000-0000-4000-8000-000000000025", code: "CDO-MACABALAN", name: "Barangay Macabalan" },
  { id: "b1000000-0000-4000-8000-000000000026", code: "CDO-MAMBUAYA", name: "Barangay Mambuaya" },
  { id: "b1000000-0000-4000-8000-000000000027", code: "CDO-NAZARETH", name: "Barangay Nazareth" },
  {
    id: "b1000000-0000-4000-8000-000000000028",
    code: "CDO-PAGALUNGAN",
    name: "Barangay Pagalungan",
  },
  { id: "b1000000-0000-4000-8000-000000000029", code: "CDO-PAGATPAT", name: "Barangay Pagatpat" },
  { id: "b1000000-0000-4000-8000-000000000030", code: "CDO-PATAG", name: "Barangay Patag" },
  { id: "b1000000-0000-4000-8000-000000000031", code: "CDO-PIGSAG-AN", name: "Barangay Pigsag-an" },
  { id: "b1000000-0000-4000-8000-000000000032", code: "CDO-PUERTO", name: "Barangay Puerto" },
  { id: "b1000000-0000-4000-8000-000000000033", code: "CDO-PUNTOD", name: "Barangay Puntod" },
  { id: "b1000000-0000-4000-8000-000000000034", code: "CDO-SAN-SIMON", name: "Barangay San Simon" },
  { id: "b1000000-0000-4000-8000-000000000035", code: "CDO-TABLON", name: "Barangay Tablon" },
  { id: "b1000000-0000-4000-8000-000000000036", code: "CDO-TAGLIMAO", name: "Barangay Taglimao" },
  { id: "b1000000-0000-4000-8000-000000000037", code: "CDO-TAGPANGI", name: "Barangay Tagpangi" },
  {
    id: "b1000000-0000-4000-8000-000000000038",
    code: "CDO-TIGNAPOLOAN",
    name: "Barangay Tignapoloan",
  },
  { id: "b1000000-0000-4000-8000-000000000039", code: "CDO-TUBURAN", name: "Barangay Tuburan" },
  { id: "b1000000-0000-4000-8000-000000000040", code: "CDO-TUMPAGON", name: "Barangay Tumpagon" },
  { id: "b1000000-0000-4000-8000-000000000041", code: "CDO-BRGY-01", name: "Barangay 1" },
  { id: "b1000000-0000-4000-8000-000000000042", code: "CDO-BRGY-02", name: "Barangay 2" },
  { id: "b1000000-0000-4000-8000-000000000043", code: "CDO-BRGY-03", name: "Barangay 3" },
  { id: "b1000000-0000-4000-8000-000000000044", code: "CDO-BRGY-04", name: "Barangay 4" },
  { id: "b1000000-0000-4000-8000-000000000045", code: "CDO-BRGY-05", name: "Barangay 5" },
  { id: "b1000000-0000-4000-8000-000000000046", code: "CDO-BRGY-06", name: "Barangay 6" },
  { id: "b1000000-0000-4000-8000-000000000047", code: "CDO-BRGY-07", name: "Barangay 7" },
  { id: "b1000000-0000-4000-8000-000000000048", code: "CDO-BRGY-08", name: "Barangay 8" },
  { id: "b1000000-0000-4000-8000-000000000049", code: "CDO-BRGY-09", name: "Barangay 9" },
  { id: "b1000000-0000-4000-8000-000000000050", code: "CDO-BRGY-10", name: "Barangay 10" },
  { id: "b1000000-0000-4000-8000-000000000051", code: "CDO-BRGY-11", name: "Barangay 11" },
  { id: "b1000000-0000-4000-8000-000000000052", code: "CDO-BRGY-12", name: "Barangay 12" },
  { id: "b1000000-0000-4000-8000-000000000053", code: "CDO-BRGY-13", name: "Barangay 13" },
  { id: "b1000000-0000-4000-8000-000000000054", code: "CDO-BRGY-14", name: "Barangay 14" },
  { id: "b1000000-0000-4000-8000-000000000055", code: "CDO-BRGY-15", name: "Barangay 15" },
  { id: "b1000000-0000-4000-8000-000000000056", code: "CDO-BRGY-16", name: "Barangay 16" },
  { id: "b1000000-0000-4000-8000-000000000057", code: "CDO-BRGY-17", name: "Barangay 17" },
  { id: "b1000000-0000-4000-8000-000000000058", code: "CDO-BRGY-18", name: "Barangay 18" },
  { id: "b1000000-0000-4000-8000-000000000059", code: "CDO-BRGY-19", name: "Barangay 19" },
  { id: "b1000000-0000-4000-8000-000000000060", code: "CDO-BRGY-20", name: "Barangay 20" },
  { id: "b1000000-0000-4000-8000-000000000061", code: "CDO-BRGY-21", name: "Barangay 21" },
  { id: "b1000000-0000-4000-8000-000000000062", code: "CDO-BRGY-22", name: "Barangay 22" },
  { id: "b1000000-0000-4000-8000-000000000063", code: "CDO-BRGY-23", name: "Barangay 23" },
  { id: "b1000000-0000-4000-8000-000000000064", code: "CDO-BRGY-24", name: "Barangay 24" },
  { id: "b1000000-0000-4000-8000-000000000065", code: "CDO-BRGY-25", name: "Barangay 25" },
  { id: "b1000000-0000-4000-8000-000000000066", code: "CDO-BRGY-26", name: "Barangay 26" },
  { id: "b1000000-0000-4000-8000-000000000067", code: "CDO-BRGY-27", name: "Barangay 27" },
  { id: "b1000000-0000-4000-8000-000000000068", code: "CDO-BRGY-28", name: "Barangay 28" },
  { id: "b1000000-0000-4000-8000-000000000069", code: "CDO-BRGY-29", name: "Barangay 29" },
  { id: "b1000000-0000-4000-8000-000000000070", code: "CDO-BRGY-30", name: "Barangay 30" },
  { id: "b1000000-0000-4000-8000-000000000071", code: "CDO-BRGY-31", name: "Barangay 31" },
  { id: "b1000000-0000-4000-8000-000000000072", code: "CDO-BRGY-32", name: "Barangay 32" },
  { id: "b1000000-0000-4000-8000-000000000073", code: "CDO-BRGY-33", name: "Barangay 33" },
  { id: "b1000000-0000-4000-8000-000000000074", code: "CDO-BRGY-34", name: "Barangay 34" },
  { id: "b1000000-0000-4000-8000-000000000075", code: "CDO-BRGY-35", name: "Barangay 35" },
  { id: "b1000000-0000-4000-8000-000000000076", code: "CDO-BRGY-36", name: "Barangay 36" },
  { id: "b1000000-0000-4000-8000-000000000077", code: "CDO-BRGY-37", name: "Barangay 37" },
  { id: "b1000000-0000-4000-8000-000000000078", code: "CDO-BRGY-38", name: "Barangay 38" },
  { id: "b1000000-0000-4000-8000-000000000079", code: "CDO-BRGY-39", name: "Barangay 39" },
  { id: "b1000000-0000-4000-8000-000000000080", code: "CDO-BRGY-40", name: "Barangay 40" },
];

export const PROFILES: Profile[] = [
  {
    id: "a0000000-0000-4000-8000-000000000001",
    displayName: "Ana Reyes",
    role: "administrator",
    active: true,
    createdAt: "2026-01-12T02:00:00Z",
  },
  {
    id: "a0000000-0000-4000-8000-000000000002",
    displayName: "Dr. Lito Santos",
    role: "veterinary_staff",
    active: true,
    createdAt: "2026-01-14T02:00:00Z",
  },
  {
    id: "a0000000-0000-4000-8000-000000000003",
    displayName: "Jonas Uy",
    role: "field_personnel",
    active: true,
    createdAt: "2026-02-02T02:00:00Z",
  },
  {
    /*
      A second Field Personnel, existing so that tests which GRANT or REVOKE a
      capability have someone to do it to.

      The store is global and shared by every parallel test worker and both
      device projects. A test that granted `view_aggregate_map` to Jonas made
      the map endpoint answer differently for every other spec asserting that
      Field Personnel are refused — a race that surfaced as one project failing
      while the other passed. Mutating a profile nobody else asserts about
      removes the class of problem rather than serialising around it.

      Reachable only via the identipet_dev_profile cookie; the role switcher
      still resolves Field Personnel to Jonas.
    */
    id: "a0000000-0000-4000-8000-000000000004",
    displayName: "Lorna Vergara",
    role: "field_personnel",
    active: true,
    createdAt: "2026-02-02T02:05:00Z",
  },
];

/** Streets in Cagayan de Oro City. Used only to make fixture addresses plausible. */
export const CDO_STREETS = [
  "Corrales Avenue",
  "Velez Street",
  "Hayes Street",
  "Capistrano Street",
  "Tiano Brothers Street",
  "Yacapin Street",
];

function owner(
  n: number,
  first: string,
  middle: string | null,
  last: string,
  barangayIndex: number,
  overrides: Partial<Owner> = {},
): Owner {
  const barangay = BARANGAYS[barangayIndex]!;
  const full = [first, middle, last].filter(Boolean).join(" ");

  return {
    id: `c0000000-0000-4000-8000-00000000000${n}`,
    firstName: first,
    middleName: middle,
    lastName: last,
    fullName: full,
    contactNumber: `+63 917 555 0${100 + n}`,
    email: `owner${n}@example.test`,
    // Real Cagayan de Oro streets, so an address never reads as belonging to
    // some other city while its barangay says otherwise. The house numbers and
    // the households themselves are invented.
    addressLine: `${10 + n} ${CDO_STREETS[n % CDO_STREETS.length]}`,
    barangayId: barangay.id,
    barangayName: barangay.name,
    hasHouseholdLocation: true,
    locationSource: "device_gps",
    locationVerifiedAt: "2026-06-01T03:00:00Z",
    registrationStatus: "verified",
    createdAt: "2026-03-01T02:30:00Z",
    updatedAt: "2026-06-01T03:00:00Z",
    version: 3,
    archivedAt: null,
    archiveReason: null,
    ...overrides,
  };
}

export const OWNERS: Owner[] = [
  owner(1, "Carmela", "B.", "Aquino", 0),
  owner(2, "Rodrigo", null, "Villanueva", 1),
  owner(3, "Liwayway", "P.", "Mercado", 0, {
    registrationStatus: "verified",
    hasHouseholdLocation: false,
    locationSource: null,
    locationVerifiedAt: null,
  }),
  owner(4, "Teodoro", "M.", "Bautista", 2),
  owner(5, "Imelda", null, "Ocampo", 3, {
    registrationStatus: "verified",
    hasHouseholdLocation: true,
    locationSource: "manual_pin",
    locationVerifiedAt: null,
  }),
  // Deliberate near-duplicate of #1, to exercise the duplicate-warning path.
  owner(6, "Carmela", null, "Aquino", 0, {
    registrationStatus: "verified",
    hasHouseholdLocation: false,
    locationSource: null,
    locationVerifiedAt: null,
  }),
];

function pet(
  n: number,
  ownerIndex: number,
  name: string,
  species: Pet["species"],
  breed: string,
  sex: Pet["sex"],
  color: string,
  birthDate: string | null,
  marks: string | null,
  overrides: Partial<Pet> = {},
): Pet {
  return {
    id: `d0000000-0000-4000-8000-00000000000${n}`,
    ownerId: OWNERS[ownerIndex]!.id,
    name,
    species,
    breed,
    sex,
    color,
    birthDate,
    distinguishingMarks: marks,
    photoPath: null,
    registrationStatus: "verified",
    createdAt: "2026-03-01T02:40:00Z",
    updatedAt: "2026-06-01T03:10:00Z",
    version: 2,
    archivedAt: null,
    archiveReason: null,
    ...overrides,
  };
}

export const PETS: Pet[] = [
  pet(1, 0, "Bantay", "dog", "Aspin", "male", "Brown and white", "2022-04-18", "Notched left ear"),
  pet(2, 0, "Muning", "cat", "Puspin", "female", "Orange tabby", "2023-09-02", "White chest patch"),
  pet(3, 1, "Rocky", "dog", "Labrador Retriever", "male", "Black", "2020-01-30", null),
  pet(4, 1, "Luna", "dog", "Aspin", "female", "Grey", "2024-06-11", "Curled tail"),
  pet(5, 2, "Chichay", "cat", "Puspin", "female", "Calico", null, "Missing tip of tail", {
    registrationStatus: "verified",
  }),
  pet(6, 3, "Tisoy", "dog", "Shih Tzu", "male", "Cream", "2021-11-05", null),
  pet(7, 3, "Kitty", "cat", "Persian", "female", "White", "2019-03-22", "Heterochromia"),
  pet(8, 4, "Bruno", "dog", "Aspin", "male", "Tan", "2025-02-14", "Scar above right eye", {
    registrationStatus: "verified",
  }),
];

export const TAGS: NfcTag[] = [
  {
    id: "e0000000-0000-4000-8000-000000000001",
    tokenHash: "ff25d2389ab7917a77cc0c3546331401054d53cb7b2edeedb7b4e7742bb5286d",
    petId: PETS[0]!.id,
    status: "active",
    issuedAt: "2026-03-02T01:00:00Z",
    verifiedAt: "2026-03-02T01:02:00Z",
    revokedAt: null,
    revokedReason: null,
    replacedTagId: null,
    label: null,
  },
  {
    id: "e0000000-0000-4000-8000-000000000002",
    tokenHash: "a1bf4dc2c0cea821798c38e16fcc1667d6f0504afa821b181672035fc5967890",
    petId: PETS[2]!.id,
    status: "active",
    issuedAt: "2026-03-05T01:00:00Z",
    verifiedAt: "2026-03-05T01:01:00Z",
    revokedAt: null,
    revokedReason: null,
    replacedTagId: null,
    label: null,
  },
  // A replaced tag, so tag history has something real to show.
  {
    id: "e0000000-0000-4000-8000-000000000003",
    tokenHash: "f05830e0155e5a72c4b2884470d87c4d48a32ab03ace83bb1679d613d0a1676d",
    petId: PETS[5]!.id,
    status: "replaced",
    issuedAt: "2026-03-08T01:00:00Z",
    verifiedAt: "2026-03-08T01:01:00Z",
    revokedAt: "2026-07-01T05:00:00Z",
    revokedReason: "Collar lost; replacement tag issued.",
    replacedTagId: null,
    label: null,
  },
  {
    id: "e0000000-0000-4000-8000-000000000004",
    tokenHash: "24d198c3f0e84b031928781ce540f34a2d2d54aa4ada0c955257ead99f7da5e4",
    petId: PETS[5]!.id,
    status: "active",
    issuedAt: "2026-07-01T05:05:00Z",
    verifiedAt: "2026-07-01T05:06:00Z",
    revokedAt: null,
    revokedReason: null,
    replacedTagId: "e0000000-0000-4000-8000-000000000003",
    label: null,
  },
];

export const VACCINATIONS: VaccinationRecord[] = [
  {
    id: "f0000000-0000-4000-8000-000000000001",
    petId: PETS[0]!.id,
    vaccineName: "Anti-Rabies",
    dateAdministered: "2026-05-10",
    nextDueDate: "2027-05-10",
    dose: "1 mL",
    manufacturer: "Placeholder Biologics",
    batchLot: "LOT-0001",
    administeredBy: "Dr. Lito Santos",
    facility: "City Veterinary Office",
    notes: null,
    correctedFromId: null,
    correctionReason: null,
    archivedAt: null,
    archiveReason: null,
  },
  {
    id: "f0000000-0000-4000-8000-000000000002",
    petId: PETS[0]!.id,
    vaccineName: "5-in-1 (DHLPP)",
    dateAdministered: "2026-05-10",
    nextDueDate: "2026-09-10",
    dose: "1 mL",
    manufacturer: "Placeholder Biologics",
    batchLot: "LOT-0002",
    administeredBy: "Dr. Lito Santos",
    facility: "City Veterinary Office",
    notes: null,
    correctedFromId: null,
    correctionReason: null,
    archivedAt: null,
    archiveReason: null,
  },
  {
    id: "f0000000-0000-4000-8000-000000000003",
    petId: PETS[2]!.id,
    vaccineName: "Anti-Rabies",
    dateAdministered: "2025-04-02",
    nextDueDate: "2026-04-02", // deliberately overdue
    dose: "1 mL",
    manufacturer: "Placeholder Biologics",
    batchLot: "LOT-0003",
    administeredBy: "Dr. Lito Santos",
    facility: "City Veterinary Office",
    notes: null,
    correctedFromId: null,
    correctionReason: null,
    archivedAt: null,
    archiveReason: null,
  },
  {
    id: "f0000000-0000-4000-8000-000000000004",
    petId: PETS[1]!.id,
    vaccineName: "Anti-Rabies",
    dateAdministered: "2026-08-01",
    nextDueDate: "2027-08-01",
    dose: "0.5 mL",
    manufacturer: "Placeholder Biologics",
    batchLot: "LOT-0004",
    administeredBy: "Dr. Lito Santos",
    facility: "City Veterinary Office",
    notes: null,
    correctedFromId: null,
    correctionReason: null,
    archivedAt: null,
    archiveReason: null,
  },
];

/**
 * DEV ONLY — plaintext tokens mapped to fixture tags.
 *
 * This map exists solely because there is no server-side resolver yet. In the
 * real system a plaintext token is NEVER stored: the database holds only a
 * SHA-256 of it, the resolver hashes the scanned value and compares. Delete
 * this map the moment `resolve_tag` is wired up (Chunk 6).
 *
 * Use these with the manual-entry fallback on the scan screen to exercise each
 * outcome without physical hardware:
 *   a1b2… → known (Bantay)      0f1e… → known, overdue vaccination (Rocky)
 *   1122… → inactive (replaced) ffee… → known (Tisoy, replacement tag)
 */
export const DEV_TOKENS: Record<string, string> = {
  a1b2c3d4e5f60718293a4b5c6d7e8f90: "e0000000-0000-4000-8000-000000000001",
  "0f1e2d3c4b5a69788796a5b4c3d2e1f0": "e0000000-0000-4000-8000-000000000002",
  "11223344556677889900aabbccddeeff": "e0000000-0000-4000-8000-000000000003",
  ffeeddccbbaa00998877665544332211: "e0000000-0000-4000-8000-000000000004",
};

export const SCAN_EVENTS: ScanEvent[] = [
  {
    id: "1",
    occurredAt: "2026-08-30T01:15:00Z",
    petId: PETS[0]!.id,
    actorId: PROFILES[2]!.id,
    result: "known",
    source: "online",
  },
  {
    id: "2",
    occurredAt: "2026-08-30T01:22:00Z",
    petId: null,
    actorId: PROFILES[2]!.id,
    result: "unknown",
    source: "online",
  },
  {
    id: "3",
    occurredAt: "2026-08-30T02:04:00Z",
    petId: PETS[5]!.id,
    actorId: PROFILES[1]!.id,
    result: "inactive",
    source: "online",
  },
  {
    id: "4",
    occurredAt: "2026-08-31T00:40:00Z",
    petId: PETS[2]!.id,
    actorId: PROFILES[1]!.id,
    result: "known",
    source: "offline_queued",
  },
];
