import {
  OFFLINE_REGISTER_PATH,
  offlineRegisterSnapshotSchema,
  type OfflineRegisterSnapshot,
  type ScanResolution,
} from "@identipet/domain";
import { fetchOfflineRegister, type RequestIdentity } from "./api";
import {
  MAX_AGE_MS,
  projectOwner,
  projectPet,
  recallRecord,
  retainRegister,
  type CachedRecord,
} from "./record-cache";
import { tagStore, updateRegister, writeRegister } from "./register-store";
import { currentGeneration, isCurrentGeneration, scopeId, type StaffScope } from "./scope";
import { vaultRead, vaultWrite } from "./vault";

/**
 * The whole register on the phone, kept current without anybody pressing
 * anything.
 *
 * Every time the phone can reach the office it reads ONE snapshot of every
 * household, animal and tag this account may see (`GET /api/offline-register`)
 * and saves it in the account's encrypted vault. Pets, Owners and the Scan tab
 * read that copy whenever the server cannot be reached, so the register is
 * there in airplane mode with no "prepare" step.
 *
 * ## Rules
 *
 *   * Same allowlist as every saved copy (record-cache.ts): names, barangay,
 *     animal details and vaccination standing. No phone numbers, street
 *     addresses, coordinates or photographs.
 *   * A snapshot that says `complete: false`, or that fails to parse, removes
 *     nothing: a partial answer is not proof that a record was deleted.
 *   * Records this phone registered offline are not in the snapshot until they
 *     sync; the lists keep showing them from the queue, and the refresh that
 *     follows a successful sync brings in the server's copy.
 *   * Tags are kept as SHA-256 digests only — the same digest the server
 *     stores. The phone hashes the code it reads and compares; no tag code is
 *     ever written to storage.
 */

export { OFFLINE_REGISTER_PATH };

/*
  Calibration. One full copy costs about 0.45 KB per record before
  compression (measured: 30,000 households + 50,000 animals + 50,000 tags is
  ~47 MB of JSON), so how often a phone re-reads the whole register has to
  shrink as the register grows. Changes this phone made, and coming back
  online, always refresh straight away; the interval only covers records
  other staff added meanwhile.
*/
const MINUTE = 60 * 1000;
/** Refresh interval when nothing new has synced, by register size. */
export function refreshIntervalMs(records: number): number {
  if (records <= 500) return 15 * MINUTE; // ≤ ~0.2 MB a copy
  if (records <= 3_000) return 30 * MINUTE; // ≤ ~1.4 MB a copy
  return 60 * MINUTE;
}
/** Kept for callers and tests: the interval for a small register. */
export const REFRESH_INTERVAL_MS = refreshIntervalMs(0);
/** A forced refresh is still never sooner than this after the last one. */
export const MIN_FORCED_GAP_MS = 30 * 1000;
/** After failures, wait 1, 2, 4 … up to 15 minutes before trying again. */
export function retryDelayAfterFailure(failures: number): number {
  return Math.min(15 * MINUTE, MINUTE * 2 ** Math.max(0, failures - 1));
}

/** The office's schema, shared with the server (packages/domain). */
export const offlineRegisterSchema = offlineRegisterSnapshotSchema;
export type OfflineRegister = OfflineRegisterSnapshot;
export type OfflineTagRow = OfflineRegisterSnapshot["tags"][number];

// ---------------------------------------------------------------------------
// Applying a snapshot
// ---------------------------------------------------------------------------

export interface RegisterStatus {
  savedAt: number;
  owners: number;
  pets: number;
  tags: number;
  complete: boolean;
}

const STATUS = "register-status.v1";

const tags = () => tagStore<OfflineTagRow>();

/** Save a parsed snapshot. Returns what was kept, or null if the session moved. */
export async function applySnapshot(
  scope: StaffScope,
  snapshot: OfflineRegister,
  generation: number,
  now = Date.now(),
): Promise<RegisterStatus | null> {
  if (!isCurrentGeneration(generation)) return null;
  const guard = { generation };

  const ownerBarangay = new Map<string, string | null>();
  const petsByOwner = new Map<string, string[]>();
  const copies: CachedRecord[] = [];

  for (const owner of snapshot.owners) ownerBarangay.set(owner.id, owner.barangayId);
  for (const pet of snapshot.pets) {
    const ownerId = pet.ownerId;
    copies.push(
      projectPet(pet as never, now, "pack", {
        ownerId,
        packBarangayId: ownerId ? (ownerBarangay.get(ownerId) ?? null) : null,
      }),
    );
    if (ownerId) petsByOwner.set(ownerId, [...(petsByOwner.get(ownerId) ?? []), pet.id]);
  }
  for (const owner of snapshot.owners) {
    const copy = projectOwner(owner as never, now, "pack", owner.barangayId);
    copy.petIds = petsByOwner.get(owner.id) ?? [];
    copies.push(copy);
  }

  if (snapshot.complete) {
    // The whole register, replaced in one switch (register-store.ts).
    await writeRegister(scope, copies, now);
  } else {
    // A partial answer adds and updates, and removes nothing.
    const incoming = new Map(copies.map((c) => [`${c.kind}:${c.id}`, c]));
    await updateRegister(
      scope,
      (held) => [...held.filter((r) => !incoming.has(`${r.kind}:${r.id}`)), ...incoming.values()],
      now,
    );
  }
  if (!isCurrentGeneration(generation)) return null;
  if (snapshot.complete) {
    await retainRegister(
      scope,
      {
        owners: new Set(snapshot.owners.map((o) => o.id)),
        pets: new Set(snapshot.pets.map((p) => p.id)),
      },
      guard,
    );
  }
  if (!isCurrentGeneration(generation)) return null;

  // A partial snapshot keeps the previous tag index rather than shrinking it.
  if (snapshot.complete) {
    await tags().write(scope, snapshot.tags, now);
  }
  const status: RegisterStatus = {
    savedAt: now,
    owners: snapshot.owners.length,
    pets: snapshot.pets.length,
    tags: snapshot.tags.length,
    complete: snapshot.complete,
  };
  await vaultWrite(scope, STATUS, status);
  return status;
}

/** When the phone's copy of the register was last refreshed, if ever. */
export async function registerStatus(scope: StaffScope): Promise<RegisterStatus | null> {
  const read = await vaultRead<RegisterStatus>(scope, STATUS);
  if (read.kind !== "ok") return null;
  return Date.now() - read.value.savedAt < MAX_AGE_MS ? read.value : null;
}

// ---------------------------------------------------------------------------
// Refreshing
// ---------------------------------------------------------------------------

export type RefreshResult =
  | { kind: "refreshed"; status: RegisterStatus }
  | { kind: "skipped" }
  | { kind: "failed"; message: string };

interface RefreshState {
  scope: string;
  generation: number;
  lastSuccessAt: number;
  retryAt: number;
  failures: number;
  /** Households + animals in the last copy, to pick the interval. */
  records: number;
  inFlight?: Promise<RefreshResult>;
}

let state: RefreshState | undefined;

/** Tests start each case with no refresh history in this "process". */
export function resetRefreshForTests(): void {
  state = undefined;
}

/** A register larger than this many parts is refused rather than fetched forever. */
export const MAX_PARTS = 200;

/**
 * Read the register in parts and join them.
 *
 * The server sends at most a few MB per answer (its hosting refuses more), so
 * a large register comes as `part` 1..`parts`. A server that does not page
 * sends no `parts` and is read as a single part. If ANY part fails, or a part
 * says it is not complete, the joined copy is marked incomplete, so nothing
 * on the phone is removed on the strength of a partial read.
 */
export async function fetchAllParts(
  identity: RequestIdentity,
): Promise<{ kind: "ok"; data: unknown } | { kind: "failed"; message: string }> {
  const joined = {
    generatedAt: "",
    complete: true,
    owners: [] as unknown[],
    pets: [] as unknown[],
    tags: [] as unknown[],
    barangays: [] as unknown[],
  };
  let parts = 1;
  for (let part = 1; part <= parts; part++) {
    const response = await fetchOfflineRegister(identity, part);
    if (response.kind !== "ok") return { kind: "failed", message: response.message };
    const body = response.data as Record<string, unknown> | null;
    if (!body || typeof body !== "object") {
      return { kind: "failed", message: "The office sent a register this app cannot read." };
    }
    if (part === 1) {
      const declared = body.parts;
      if (declared !== undefined) {
        if (
          !Number.isInteger(declared) ||
          (declared as number) < 1 ||
          (declared as number) > MAX_PARTS
        ) {
          return { kind: "failed", message: "The office sent a register this app cannot read." };
        }
        parts = declared as number;
      }
      joined.generatedAt = String(body.generatedAt ?? "");
    } else if (body.parts !== parts || body.part !== part) {
      // The register changed shape while it was being read: try again later.
      return { kind: "failed", message: "The register changed while it was being saved." };
    }
    if (body.complete !== true) joined.complete = false;
    for (const key of ["owners", "pets", "tags", "barangays"] as const) {
      const list = body[key];
      if (Array.isArray(list)) joined[key].push(...list);
      else if (key !== "barangays") {
        return { kind: "failed", message: "The office sent a register this app cannot read." };
      }
    }
  }
  return { kind: "ok", data: joined };
}

/**
 * Refresh the phone's copy of the register if it is due.
 *
 * Due when it has never run in this session; when `force` is set (this
 * phone's records were just applied, or the phone came back online) and the
 * last refresh is at least `MIN_FORCED_GAP_MS` old; or when the last refresh
 * is older than `refreshIntervalMs` for the register's size. Never while a
 * failure back-off is running, and one at a time.
 */
export function refreshOfflineRegister(
  scope: StaffScope,
  identity: RequestIdentity,
  options: { force?: boolean; now?: () => number } = {},
): Promise<RefreshResult> {
  const now = options.now ?? Date.now;
  const generation = currentGeneration();
  const id = scopeId(scope);
  if (!state || state.scope !== id || state.generation !== generation) {
    state = { scope: id, generation, lastSuccessAt: 0, retryAt: 0, failures: 0, records: 0 };
  }
  const current = state;
  if (current.inFlight) return current.inFlight;
  const since = now() - current.lastSuccessAt;
  const due =
    now() >= current.retryAt &&
    (current.lastSuccessAt === 0 ||
      (options.force === true && since >= MIN_FORCED_GAP_MS) ||
      since >= refreshIntervalMs(current.records));
  if (!due) return Promise.resolve({ kind: "skipped" });

  current.inFlight = (async (): Promise<RefreshResult> => {
    const fetched = await fetchAllParts(identity);
    if (fetched.kind === "failed") {
      current.failures += 1;
      current.retryAt = now() + retryDelayAfterFailure(current.failures);
      return fetched;
    }
    const parsed = offlineRegisterSchema.safeParse(fetched.data);
    if (!parsed.success) {
      current.failures += 1;
      current.retryAt = now() + retryDelayAfterFailure(current.failures);
      return { kind: "failed", message: "The office sent a register this app cannot read." };
    }
    const status = await applySnapshot(scope, parsed.data, generation, now());
    if (!status) return { kind: "skipped" };
    current.lastSuccessAt = now();
    current.failures = 0;
    current.records = status.owners + status.pets;
    return { kind: "refreshed", status };
  })()
    .catch((): RefreshResult => {
      current.failures += 1;
      current.retryAt = now() + retryDelayAfterFailure(current.failures);
      return { kind: "failed", message: "The register could not be saved on this phone." };
    })
    .finally(() => {
      current.inFlight = undefined;
    });
  return current.inFlight;
}

// ---------------------------------------------------------------------------
// Offline tag lookup
// ---------------------------------------------------------------------------

export interface OfflineIdentification {
  resolution: ScanResolution;
  /** When the phone's tag list was last refreshed. */
  asOf: number;
}

/**
 * What this phone's saved register says about a tag, by its digest.
 *
 * Null when there is no usable tag list (never refreshed, or older than the
 * offline window) — the scan is then only logged, as before. A digest that is
 * not in a current list is reported as not found on this phone, which can be
 * wrong for a tag issued since the last refresh; the screen says so.
 */
export async function identifyOffline(
  scope: StaffScope,
  digest: string,
  now = Date.now(),
): Promise<OfflineIdentification | null> {
  const read = await tags().read(scope);
  if (read.savedAt === null || now - read.savedAt >= MAX_AGE_MS) return null;
  const asOf = read.savedAt;
  const row = read.items.find((r) => r.tokenDigest === digest);

  if (!row) return { asOf, resolution: { result: "unknown" } };
  if (row.status !== "active") {
    return {
      asOf,
      resolution: {
        result: "inactive",
        detail:
          row.status === "replaced"
            ? "This tag was replaced by a newer one."
            : "This tag was deactivated.",
      },
    };
  }
  if (row.inStorage) {
    return {
      asOf,
      resolution: { result: "unassigned", label: row.label, awaitingVerification: false },
    };
  }
  const pet = row.petId ? await recallRecord(scope, "pet", row.petId) : null;
  if (!pet) {
    // On an animal this account may not see, or not in the saved copy.
    return { asOf, resolution: { result: "unauthorized" } };
  }
  return {
    asOf,
    resolution: {
      result: "known",
      pet: {
        petId: pet.id,
        name: pet.name,
        species: pet.species,
        breed: pet.breed,
        color: pet.color,
        distinguishingMarks: pet.markings,
        registrationStatus: pet.registrationStatus,
        vaccinationStanding: pet.vaccination,
        owner: null,
      },
    },
  };
}
