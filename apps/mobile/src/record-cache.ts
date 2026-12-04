import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import type {
  DeviceOwnerDetail,
  DeviceOwnerSummary,
  DevicePetDetail,
  DevicePetSummary,
  PetSpecies,
  RegistrationStatus,
  VaccinationStanding,
} from "@identipet/domain";
import { isCurrentGeneration, offlineAccess, type OfflineAccess, type StaffScope } from "./scope";
import { serialise } from "./serial";
import { readRegister, updateRegister } from "./register-store";
import { vaultRead, vaultScopes, vaultWipe, vaultWrite } from "./vault";
import { DEVICE_SCOPE } from "./sealed-list";
import { scopeId } from "./scope";

export { base64Bytes, utf8Decode, utf8Encode } from "./text-bytes";

/**
 * Saved copies of register records, for streets with no signal.
 *
 * ## What is kept (the allowlist)
 *
 * Only what a field officer needs to recognise a household or an animal and
 * follow the link between them. Everything is copied field by field from the
 * server's shape — never spread — so a field added to the API later is not
 * saved by accident:
 *
 *   * Owner: id, display name and its parts (first, middle, last), barangay
 *     (id and name), registration status, the row version, and the ids of its
 *     animals.
 *   * Pet: id, name, species, sex, breed, colour, markings, formatted age,
 *     registration status, row version, owner id and display name, and the
 *     vaccination STANDING (current / due soon / overdue / none) with the time
 *     it was read.
 *
 * The row version and the name parts are what an offline edit needs: the
 * version is sent with the edit so the server can refuse it if the record
 * changed meanwhile, and a household's name is edited in its parts. Neither is
 * contact information.
 *
 * NOT kept: phone number, email, street address, coordinates (never in these
 * shapes anyway), photographs, vaccination rows, tag labels or tokens,
 * credentials.
 *
 * ## Limits
 *
 *   * Recently opened: the 30 most recent entries (owners and pets together),
 *     as before.
 *   * Prepared for a field visit: up to 300 households and 600 animals,
 *     counted separately so a prepared barangay is not pushed out by browsing.
 *     This is the one documented change to the old limits: preparing a visit
 *     is the point of the feature, and 30 records is less than one barangay.
 *   * Seven days from when each copy was saved, then it is dropped unread.
 *   * Seven days from the last online authorization check (see scope.ts),
 *     after which nothing is shown until the phone reaches the server again.
 *
 * ## Scope
 *
 * Sealed per staff account and deployment (vault.ts). Wiped on sign-out and on
 * a sign-in as anybody else or anywhere else; kept across a restart by the same
 * person inside the window.
 *
 * ## Refusals
 *
 * Only an OFFLINE failure falls back to a copy. A refusal or a 404 means the
 * record is gone or no longer this person's to see, and the copy is evicted.
 * An archived record is evicted the same way. A partial list page is never
 * taken as proof that anything missing from it was deleted.
 */

export type RecordKind = "pet" | "owner";
export type CacheOrigin = "recent" | "pack";

export interface CachedOwner {
  kind: "owner";
  id: string;
  displayName: string;
  firstName: string | null;
  middleName: string | null;
  lastName: string | null;
  /** The row version, for an offline edit; null if the source did not send it. */
  version: number | null;
  barangayId: string | null;
  barangayName: string | null;
  registrationStatus: RegistrationStatus;
  petIds: string[];
  createdAt?: string | null;
  cachedAt: number;
  origin: CacheOrigin;
  /** The barangay a field-visit pack saved it for, if any. */
  packBarangayId: string | null;
}

export interface CachedPet {
  kind: "pet";
  id: string;
  name: string;
  species: PetSpecies;
  sex: string | null;
  breed: string | null;
  color: string | null;
  markings: string | null;
  age: string;
  registrationStatus: RegistrationStatus;
  /** The row version, for an offline edit; null if the source did not send it. */
  version: number | null;
  ownerId: string | null;
  ownerDisplayName: string;
  vaccination: VaccinationStanding;
  /** When the vaccination standing above was read from the server. */
  vaccinationAsOf: number;
  createdAt?: string | null;
  cachedAt: number;
  origin: CacheOrigin;
  packBarangayId: string | null;
}

export type CachedRecord = CachedOwner | CachedPet;

export const MAX_RECENT = 30;
/*
  No cap on the register: it is kept in shards (register-store.ts), so its
  size is bounded by storage, not by one value. Only the "recently opened"
  copies in this module's own value are capped, at MAX_RECENT.
*/
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const NAME = "records.v2";

// ---------------------------------------------------------------------------
// The allowlist
// ---------------------------------------------------------------------------

type OwnerSource = (DeviceOwnerSummary | DeviceOwnerDetail) & {
  barangayId?: string | null;
  barangayName?: string | null;
  firstName?: string | null;
  middleName?: string | null;
  lastName?: string | null;
  version?: number;
  createdAt?: string | null;
  pets?: DevicePetSummary[];
};

type PetSource = (DevicePetSummary | DevicePetDetail) & {
  ownerId?: string | null;
  sex?: string | null;
  version?: number;
  createdAt?: string | null;
};

const str = (value: unknown): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

export function projectOwner(
  source: OwnerSource,
  at: number,
  origin: CacheOrigin,
  packBarangayId: string | null = null,
): CachedOwner {
  const createdAt = str(source.createdAt);
  return {
    kind: "owner",
    id: String(source.id),
    displayName: String(source.name ?? ""),
    firstName: str(source.firstName),
    middleName: str(source.middleName),
    lastName: str(source.lastName),
    version: num(source.version),
    barangayId: str(source.barangayId),
    barangayName: str(source.barangayName),
    registrationStatus: source.registrationStatus,
    petIds: Array.isArray(source.pets) ? source.pets.map((p) => String(p.id)) : [],
    ...(createdAt ? { createdAt } : {}),
    cachedAt: at,
    origin,
    packBarangayId,
  };
}

export function projectPet(
  source: PetSource,
  at: number,
  origin: CacheOrigin,
  extra: { ownerId?: string | null; packBarangayId?: string | null } = {},
): CachedPet {
  const createdAt = str(source.createdAt);
  return {
    kind: "pet",
    id: String(source.id),
    name: String(source.name ?? ""),
    species: source.species,
    sex: str(source.sex),
    breed: str(source.breed),
    color: str(source.color),
    markings: str(source.markings),
    age: String(source.age ?? ""),
    registrationStatus: source.registrationStatus,
    version: num(source.version),
    ownerId: str(extra.ownerId ?? source.ownerId),
    ownerDisplayName: String(source.ownerName ?? ""),
    vaccination: source.vaccination,
    vaccinationAsOf: at,
    ...(createdAt ? { createdAt } : {}),
    cachedAt: at,
    origin,
    packBarangayId: extra.packBarangayId ?? null,
  };
}

/** Whether a server record is archived — evicted rather than saved. */
function isArchived(source: unknown): boolean {
  const archivedAt = (source as { archivedAt?: unknown } | null)?.archivedAt;
  return typeof archivedAt === "string" && archivedAt.length > 0;
}

// ---------------------------------------------------------------------------
// Legacy cache
// ---------------------------------------------------------------------------

const LEGACY_STORE_KEY = "identipet.records.v1";
const LEGACY_KEY_NAME = "identipet.records.key.v1";

let legacyPurged: Promise<void> | null = null;

/**
 * The first cache held whole records — phone numbers included — under one
 * device-wide key, not scoped to anybody. It is purged, not migrated, before
 * the new cache is read: it cannot be attributed to an account or deployment,
 * and the next authorized read refills what is needed.
 */
export function purgeLegacyCache(): Promise<void> {
  legacyPurged ??= (async () => {
    try {
      await AsyncStorage.removeItem(LEGACY_STORE_KEY);
    } catch {
      // Retried on the next start.
      legacyPurged = null;
    }
    try {
      await SecureStore.deleteItemAsync(LEGACY_KEY_NAME);
    } catch {
      // A key with nothing sealed under it opens nothing.
    }
  })();
  return legacyPurged;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

const lanes = new Map<string, ReturnType<typeof serialise<CachedRecord>>>();

function lane(scope: StaffScope) {
  const id = scopeId(scope);
  let mutate = lanes.get(id);
  if (!mutate) {
    mutate = serialise<CachedRecord>(
      async () => {
        await purgeLegacyCache();
        const read = await vaultRead<CachedRecord[]>(scope, NAME);
        return read.kind === "ok" && Array.isArray(read.value) ? read.value : [];
      },
      (records) => vaultWrite(scope, NAME, records),
    );
    lanes.set(id, mutate);
  }
  return mutate;
}

const keyOf = (r: { kind: RecordKind; id: string }) => `${r.kind}:${r.id}`;

/** Fresh copies only: neither past the offline window nor from the future. */
export function isFresh(record: CachedRecord, now: number): boolean {
  return now - record.cachedAt < MAX_AGE_MS && record.cachedAt <= now + 5 * 60_000;
}

/**
 * This module's own value holds only recently opened copies, newest first,
 * capped. Register copies live in register-store.ts; any "pack" entry left
 * here by an older version of the app is dropped, as the register replaces it.
 */
export function prune(records: CachedRecord[], now: number): CachedRecord[] {
  return records
    .filter((r) => r.origin === "recent" && isFresh(r, now))
    .sort((a, b) => b.cachedAt - a.cachedAt)
    .slice(0, MAX_RECENT);
}

/**
 * Put copies in, replacing older copies of the same record.
 *
 * A record already held as part of a pack stays a pack entry when it is also
 * opened, so browsing never pushes a prepared record out of the pack's limit.
 */
/**
 * Merge two copies of the same record field by field, never replacing a whole
 * copy with a narrower projection (such as a list row without `sex` or
 * `packBarangayId`). Newer non-empty values win; nullable descriptive fields
 * are cleared only when the server row `version` actually advanced.
 */
export function mergeCachedRecord<T extends CachedRecord>(
  first: T,
  second: T,
  preservePackOrigin = true,
): T {
  const [older, newer] = first.cachedAt <= second.cachedAt ? [first, second] : [second, first];
  const versionAdvanced =
    newer.version !== null && older.version !== null && newer.version > older.version;
  const origin: CacheOrigin =
    preservePackOrigin && (older.origin === "pack" || newer.origin === "pack")
      ? "pack"
      : newer.origin;

  if (older.kind === "owner" && newer.kind === "owner") {
    const barangayChanged = Boolean(
      newer.barangayId && older.barangayId && newer.barangayId !== older.barangayId,
    );
    const hasNameParts = newer.firstName !== null || newer.lastName !== null;
    const createdAt = str(newer.createdAt ?? older.createdAt);
    const merged: CachedOwner = {
      kind: "owner",
      id: newer.id,
      displayName: newer.displayName || older.displayName,
      firstName: newer.firstName ?? older.firstName,
      middleName:
        versionAdvanced && hasNameParts ? newer.middleName : (newer.middleName ?? older.middleName),
      lastName: newer.lastName ?? older.lastName,
      version: newer.version ?? older.version,
      barangayId: newer.barangayId ?? older.barangayId,
      barangayName: barangayChanged
        ? newer.barangayName
        : (newer.barangayName ?? older.barangayName),
      registrationStatus: newer.registrationStatus ?? older.registrationStatus,
      petIds: newer.petIds.length > 0 ? newer.petIds : older.petIds,
      ...(createdAt ? { createdAt } : {}),
      cachedAt: Math.max(older.cachedAt, newer.cachedAt),
      origin,
      packBarangayId: barangayChanged
        ? (newer.packBarangayId ?? newer.barangayId)
        : (newer.packBarangayId ?? older.packBarangayId),
    };
    return merged as T;
  }

  if (older.kind === "pet" && newer.kind === "pet") {
    const ownerChanged = Boolean(newer.ownerId && older.ownerId && newer.ownerId !== older.ownerId);
    const createdAt = str(newer.createdAt ?? older.createdAt);
    const merged: CachedPet = {
      kind: "pet",
      id: newer.id,
      name: newer.name || older.name,
      species: newer.species ?? older.species,
      sex: newer.sex ?? older.sex,
      breed: versionAdvanced ? newer.breed : (newer.breed ?? older.breed),
      color: versionAdvanced ? newer.color : (newer.color ?? older.color),
      markings: versionAdvanced ? newer.markings : (newer.markings ?? older.markings),
      age: newer.age || older.age,
      registrationStatus: newer.registrationStatus ?? older.registrationStatus,
      version: newer.version ?? older.version,
      ownerId: newer.ownerId ?? older.ownerId,
      ownerDisplayName: newer.ownerDisplayName || older.ownerDisplayName,
      vaccination: newer.vaccination ?? older.vaccination,
      vaccinationAsOf:
        newer.vaccinationAsOf >= older.vaccinationAsOf
          ? newer.vaccinationAsOf
          : older.vaccinationAsOf,
      ...(createdAt ? { createdAt } : {}),
      cachedAt: Math.max(older.cachedAt, newer.cachedAt),
      origin,
      packBarangayId: ownerChanged
        ? newer.packBarangayId
        : (newer.packBarangayId ?? older.packBarangayId),
    };
    return merged as T;
  }

  return newer as T;
}

function upsert(records: CachedRecord[], incoming: CachedRecord[], now: number): CachedRecord[] {
  const byKey = new Map(records.map((r) => [keyOf(r), r]));
  for (const next of incoming) {
    const held = byKey.get(keyOf(next));
    byKey.set(keyOf(next), held ? mergeCachedRecord(held, next, true) : next);
  }
  return prune([...byKey.values()], now);
}

function replaceAll(target: CachedRecord[], next: CachedRecord[]): void {
  target.length = 0;
  target.push(...next);
}

export interface WriteGuard {
  /** The session generation the read was made under. Writes are dropped if it moved. */
  generation: number;
}

/**
 * Save a record just read from the server. Never throws.
 *
 * An owner detail brings its animals along as pet copies, which is what lets
 * the relationship be followed offline in both directions.
 */
export async function rememberRecord(
  scope: StaffScope,
  kind: RecordKind,
  data: unknown,
  guard: WriteGuard,
  origin: CacheOrigin = "recent",
): Promise<void> {
  if (!isCurrentGeneration(guard.generation)) return;
  if (isArchived(data)) {
    await forgetRecord(scope, kind, String((data as { id: unknown }).id));
    return;
  }
  const now = Date.now();
  const incoming: CachedRecord[] = [];
  if (kind === "owner") {
    const owner = data as OwnerSource;
    incoming.push(projectOwner(owner, now, origin));
    for (const pet of owner.pets ?? [])
      incoming.push(projectPet(pet, now, origin, { ownerId: owner.id }));
  } else {
    incoming.push(projectPet(data as PetSource, now, origin));
  }
  await saveCopies(scope, incoming, guard);
}

/** Save already-projected copies. Never throws. */
export async function saveCopies(
  scope: StaffScope,
  incoming: CachedRecord[],
  guard: WriteGuard,
): Promise<void> {
  try {
    await lane(scope)((records) => {
      if (!isCurrentGeneration(guard.generation)) return;
      replaceAll(records, upsert(records, incoming, Date.now()));
    });
  } catch {
    // A copy that could not be kept is a convenience lost, not an error.
  }
}

/**
 * Keep only the records a COMPLETE register snapshot returned.
 *
 * The snapshot is everything this account may see, so a copy it did not return
 * — archived, moved out of reach, or deleted — goes, whether it was saved by a
 * pack, a refresh or by opening it. Only called when the server said the
 * snapshot was complete.
 */
export async function retainRegister(
  scope: StaffScope,
  present: { owners: Set<string>; pets: Set<string> },
  guard: WriteGuard,
): Promise<void> {
  try {
    await lane(scope)((records) => {
      if (!isCurrentGeneration(guard.generation)) return;
      replaceAll(
        records,
        records.filter((r) =>
          r.kind === "owner" ? present.owners.has(r.id) : present.pets.has(r.id),
        ),
      );
    });
  } catch {
    // Kept as it was: an unproven removal is no removal.
  }
}

export type SavedRead<T> =
  | { access: Extract<OfflineAccess, { allowed: true }>; records: T[] }
  | { access: Extract<OfflineAccess, { allowed: false }>; records: [] };

export interface RecentOrderable {
  id: string;
  cachedAt: number;
  createdAt?: string | null;
}

/**
 * Order saved copies newest first: registration date (`createdAt`) when
 * present, falling back to save time (`cachedAt`), then ascending `id`.
 */
export function compareRecentSaved(a: RecentOrderable, b: RecentOrderable): number {
  const aCreated = a.createdAt ? Date.parse(a.createdAt) : Number.NaN;
  const bCreated = b.createdAt ? Date.parse(b.createdAt) : Number.NaN;
  const aHasCreated = Number.isFinite(aCreated);
  const bHasCreated = Number.isFinite(bCreated);

  if (aHasCreated && bHasCreated) {
    if (bCreated !== aCreated) return bCreated - aCreated;
    const textDiff = b.createdAt!.localeCompare(a.createdAt!);
    if (textDiff !== 0) return textDiff;
    return a.id.localeCompare(b.id);
  }

  const aTime = aHasCreated ? aCreated : a.cachedAt;
  const bTime = bHasCreated ? bCreated : b.cachedAt;
  if (bTime !== aTime) return bTime - aTime;
  return a.id.localeCompare(b.id);
}

export function sortRecentSaved<T extends RecentOrderable>(records: readonly T[]): T[] {
  return [...records].sort(compareRecentSaved);
}

/** Every fresh saved copy of one kind, newest first, if offline access allows. */
export async function savedRecords<K extends RecordKind>(
  scope: StaffScope,
  kind: K,
): Promise<SavedRead<K extends "owner" ? CachedOwner : CachedPet>> {
  const access = await offlineAccess(scope);
  if (!access.allowed) return { access, records: [] };
  try {
    await purgeLegacyCache();
    const read = await vaultRead<CachedRecord[]>(scope, NAME);
    const all = read.kind === "ok" && Array.isArray(read.value) ? read.value : [];
    const now = Date.now();
    // Merge per field so a newer summary row never drops sex, packBarangayId or petIds.
    const byId = new Map<string, CachedRecord>();
    for (const record of [...(await readRegister(scope)), ...prune(all, now)]) {
      if (record.kind !== kind || !isFresh(record, now)) continue;
      const held = byId.get(record.id);
      byId.set(record.id, held ? mergeCachedRecord(held, record, true) : record);
    }
    const records = sortRecentSaved([...byId.values()]) as (K extends "owner"
      ? CachedOwner
      : CachedPet)[];
    return { access, records };
  } catch {
    return { access, records: [] };
  }
}

/** The saved copy of one record, if fresh and offline access allows. */
export async function recallRecord<K extends RecordKind>(
  scope: StaffScope,
  kind: K,
  id: string,
): Promise<(K extends "owner" ? CachedOwner : CachedPet) | null> {
  const saved = await savedRecords(scope, kind);
  return (
    ((saved.records as CachedRecord[]).find((r) => r.id === id) as
      (K extends "owner" ? CachedOwner : CachedPet) | null) ?? null
  );
}

/** Drop one record — it was refused, is gone, or was archived. */
export async function forgetRecord(scope: StaffScope, kind: RecordKind, id: string): Promise<void> {
  try {
    await updateRegister(scope, (records) =>
      records.some((r) => r.kind === kind && r.id === id)
        ? records.filter((r) => !(r.kind === kind && r.id === id))
        : null,
    );
  } catch {
    // The next complete refresh removes it anyway.
  }
  try {
    await lane(scope)((records) => {
      replaceAll(
        records,
        records.filter((r) => !(r.kind === kind && r.id === id)),
      );
    });
  } catch {
    // Nothing to do.
  }
}

/** Vault names that are unsent work, which a wipe of read copies keeps. */
export function isUnsentWork(name: string): boolean {
  return ["outbox", "runs", "photoqueue", "taglinks", "offlinetags"].some((prefix) =>
    name.startsWith(prefix),
  );
}

/** Drop every read copy for one scope. Unsent work stays, sealed. */
export async function wipeReadCopies(scope: StaffScope | string): Promise<void> {
  try {
    await purgeLegacyCache();
    await vaultWipe(scope, isUnsentWork);
  } catch {
    // Retried on the next sign-in or sign-out.
  }
}

/** Drop read copies for every scope but this one: a different person or server signed in. */
export async function wipeOtherScopesReadCopies(keep: StaffScope | null): Promise<void> {
  const keepId = keep ? scopeId(keep) : null;
  // The device's shared queues are nobody's read copies (sealed-list.ts).
  const deviceId = scopeId(DEVICE_SCOPE);
  for (const id of await vaultScopes()) {
    if (id !== keepId && id !== deviceId) await wipeReadCopies(id);
  }
  await purgeLegacyCache();
}

// ---------------------------------------------------------------------------
// Shapes the record screens render
// ---------------------------------------------------------------------------

/**
 * A saved owner in the shape the record screen renders, with every field the
 * allowlist does not keep left empty — so nothing on screen implies a value
 * that was deliberately not saved.
 */
export function ownerDetailFromCache(owner: CachedOwner, pets: CachedPet[]): DeviceOwnerDetail {
  return {
    id: owner.id,
    name: owner.displayName,
    address: null,
    registrationStatus: owner.registrationStatus,
    hasHouseholdLocation: false,
    missing: [],
    contactNumber: null,
    email: null,
    barangayName: owner.barangayName,
    firstName: owner.firstName ?? owner.displayName,
    middleName: owner.middleName,
    lastName: owner.lastName ?? "",
    addressLine: null,
    barangayId: owner.barangayId,
    version: owner.version ?? 0,
    archivedAt: null,
    archiveReason: null,
    pets: pets.map(petSummaryFromCache),
  };
}

export function petSummaryFromCache(pet: CachedPet): DevicePetSummary {
  return {
    id: pet.id,
    name: pet.name,
    species: pet.species,
    breed: pet.breed,
    color: pet.color,
    markings: pet.markings,
    age: pet.age,
    ownerName: pet.ownerDisplayName,
    registrationStatus: pet.registrationStatus,
    vaccination: pet.vaccination,
    missing: [],
  };
}

export function petDetailFromCache(pet: CachedPet): DevicePetDetail {
  return {
    ...petSummaryFromCache(pet),
    sex: pet.sex ?? "unknown",
    ownerId: pet.ownerId ?? "",
    birthDate: null,
    version: pet.version ?? 0,
    archivedAt: null,
    archiveReason: null,
    photoId: null,
    vaccinations: [],
    tags: [],
  };
}

/** The animals saved for one household, from both directions of the link. */
export function petsOfOwner(owner: CachedOwner, pets: CachedPet[]): CachedPet[] {
  const ids = new Set(owner.petIds);
  return pets.filter((p) => p.ownerId === owner.id || ids.has(p.id));
}
