/**
 * How a barangay is named in the downloaded reports.
 *
 * The register stores the named barangays as "Barangay Agusan"; the office
 * asked for the reports to follow the PSA PSGC names instead, as listed on
 * azifind.com's Cagayan de Oro City directory (PSGC 1Q 2026): "Agusan".
 * The numbered poblacion barangays keep "Barangay 1" … "Barangay 40", which is
 * how that list names them too. Only the reports change: the register, the
 * rest of the website and the phone app keep the stored name.
 */
export const PSGC_CDO_BARANGAY_NAMES: readonly string[] = [
  "Agusan",
  "Baikingon",
  "Balubal",
  "Balulang",
  ...Array.from({ length: 40 }, (_, i) => `Barangay ${i + 1}`),
  "Bayabas",
  "Bayanga",
  "Besigan",
  "Bonbon",
  "Bugo",
  "Bulua",
  "Camaman-an",
  "Canito-an",
  "Carmen",
  "Consolacion",
  "Cugman",
  "Dansolihon",
  "F. S. Catanico",
  "Gusa",
  "Indahag",
  "Iponan",
  "Kauswagan",
  "Lapasan",
  "Lumbia",
  "Macabalan",
  "Macasandig",
  "Mambuaya",
  "Nazareth",
  "Pagalungan",
  "Pagatpat",
  "Patag",
  "Pigsag-an",
  "Puerto",
  "Puntod",
  "San Simon",
  "Tablon",
  "Taglimao",
  "Tagpangi",
  "Tignapoloan",
  "Tuburan",
  "Tumpagon",
];

const OFFICIAL = new Set(PSGC_CDO_BARANGAY_NAMES);
const PREFIX = "Barangay ";

/** "Barangay Agusan" → "Agusan"; "Barangay 7" and anything unknown are left as they are. */
export function reportBarangayName(stored: string): string {
  if (OFFICIAL.has(stored)) return stored;
  if (stored.startsWith(PREFIX)) {
    const bare = stored.slice(PREFIX.length);
    if (OFFICIAL.has(bare)) return bare;
  }
  return stored;
}
