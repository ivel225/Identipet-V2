import type { CachedRecord } from "./record-cache";
import { currentGeneration, scopeId, type StaffScope } from "./scope";
import { vaultRead, vaultRemove, vaultWrite } from "./vault";

/**
 * The phone's copy of the whole register, split across many sealed values.
 *
 * ## Why split
 *
 * Android keeps app storage in one SQLite file, and reading back a single
 * value much past ~2 MB can fail outright ("row too big to fit into
 * CursorWindow"). One sealed value per register capped the phone at about
 * 1,200 households and 2,400 animals. Here the register is cut into shards of
 * `SHARD_SIZE` records — about 0.6 MB sealed each — so there is no per-record
 * ceiling; the whole store is bounded only by the storage size the app asks
 * Android for (plugins/with-storage-size.js).
 *
 * ## Never half-written
 *
 * Two shard sets, "a" and "b". A write goes to the set NOT in use, then the
 * manifest is switched to it in one write, then the old set is removed. A
 * crash part-way leaves the manifest pointing at the previous complete set,
 * never at a mix. Using two fixed names (not a fresh id per write) keeps the
 * vault's list of names from growing forever.
 *
 * ## One decryption per change
 *
 * Decrypting tens of thousands of records on every screen open would be slow,
 * so the last read is kept in memory for this account, session and set, and
 * dropped on any write or sign-out.
 */

export const SHARD_SIZE = 1500;
const MAX_READ_ATTEMPTS = 4;

interface Manifest {
  set: "a" | "b";
  shards: number;
  savedAt: number;
  revision?: number;
}

const sameManifest = (a: Manifest, b: Manifest): boolean =>
  a.set === b.set &&
  a.shards === b.shards &&
  a.savedAt === b.savedAt &&
  (a.revision ?? 0) === (b.revision ?? 0);

/** A list kept across shards under one name. See the notes above. */
function shardedList<T>(name: string) {
  const manifestName = `${name}.v1`;
  const shardName = (set: "a" | "b", i: number) => `${name}.${set}.${i}`;
  let memo: { scope: string; generation: number; set: string; items: T[] } | null = null;
  const tails = new Map<string, Promise<unknown>>();
  const activeReaders = new Map<string, number>();
  const deferredCleanups = new Map<string, () => Promise<void>>();

  async function manifestOf(scope: StaffScope): Promise<Manifest | null> {
    const read = await vaultRead<Manifest>(scope, manifestName);
    return read.kind === "ok" ? read.value : null;
  }

  async function read(scope: StaffScope): Promise<{ items: T[]; savedAt: number | null }> {
    const id = scopeId(scope);
    const generation = currentGeneration();

    for (let attempt = 0; attempt < MAX_READ_ATTEMPTS; attempt++) {
      const manifest = await manifestOf(scope);
      if (!manifest) return { items: [], savedAt: null };
      const setKey = `${manifest.set}:${manifest.savedAt}:${manifest.revision ?? 0}`;
      if (memo && memo.scope === id && memo.generation === generation && memo.set === setKey) {
        return { items: memo.items, savedAt: manifest.savedAt };
      }

      const readerKey = `${id}:${manifest.set}`;
      activeReaders.set(readerKey, (activeReaders.get(readerKey) ?? 0) + 1);
      let items: T[] | null = [];
      try {
        for (let i = 0; i < manifest.shards; i++) {
          const shard = await vaultRead<T[]>(scope, shardName(manifest.set, i));
          // A missing or unreadable shard means this set is not whole; if a swap
          // moved the manifest underneath us, retry from the new manifest below.
          if (shard.kind !== "ok" || !Array.isArray(shard.value)) {
            items = null;
            break;
          }
          items.push(...shard.value);
        }
      } finally {
        const remaining = (activeReaders.get(readerKey) ?? 1) - 1;
        if (remaining <= 0) {
          activeReaders.delete(readerKey);
          const cleanup = deferredCleanups.get(readerKey);
          if (cleanup) {
            deferredCleanups.delete(readerKey);
            void cleanup();
          }
        } else {
          activeReaders.set(readerKey, remaining);
        }
      }

      const latest = await manifestOf(scope);
      const moved = latest !== null && !sameManifest(latest, manifest);

      if (items === null) {
        if (moved) continue;
        return { items: [], savedAt: null };
      }

      // Guard against two rapid swaps cycling back onto this same set mid-read.
      if (
        latest &&
        latest.set === manifest.set &&
        (latest.savedAt !== manifest.savedAt || (latest.revision ?? 0) !== (manifest.revision ?? 0))
      ) {
        continue;
      }

      // The manifest switched while this read was running: the shards just read
      // may mix two sets, so read again from the new manifest.
      if (moved) continue;

      memo = { scope: id, generation, set: setKey, items };
      return { items, savedAt: manifest.savedAt };
    }

    return { items: [], savedAt: null };
  }

  /* One writer per account at a time; a failed write never blocks the next. */
  function queued<R>(scope: StaffScope, work: () => Promise<R>): Promise<R> {
    const id = scopeId(scope);
    const run = (tails.get(id) ?? Promise.resolve()).then(work);
    tails.set(
      id,
      run.then(
        () => undefined,
        () => undefined,
      ),
    );
    return run;
  }

  async function replace(scope: StaffScope, items: T[], now: number) {
    const id = scopeId(scope);
    const previous = await manifestOf(scope);
    const set: "a" | "b" = previous?.set === "a" ? "b" : "a";
    const targetKey = `${id}:${set}`;
    // Cancel any deferred cleanup for the inactive set we are now writing into.
    deferredCleanups.delete(targetKey);

    const shards = Math.ceil(items.length / SHARD_SIZE);
    for (let i = 0; i < shards; i++) {
      await vaultWrite(scope, shardName(set, i), items.slice(i * SHARD_SIZE, (i + 1) * SHARD_SIZE));
    }
    // Leftovers of this set from an earlier, larger write, removed before switching.
    for (let i = shards; ; i++) {
      const stale = await vaultRead(scope, shardName(set, i));
      if (stale.kind === "empty") break;
      await vaultRemove(scope, shardName(set, i)).catch(() => undefined);
    }

    // The switch: until this write lands, readers still see the previous complete set.
    const nextManifest: Manifest = {
      set,
      shards,
      savedAt: now,
      revision: (previous?.revision ?? 0) + 1,
    };
    await vaultWrite(scope, manifestName, nextManifest);
    if (memo?.scope === id) memo = null;

    if (previous && previous.set !== set) {
      const previousKey = `${id}:${previous.set}`;
      const removePrevious = async () => {
        for (let i = 0; i < previous.shards; i++) {
          await vaultRemove(scope, shardName(previous.set, i)).catch(() => undefined);
        }
      };
      // Keep the old set intact until any reader currently scanning it finishes.
      if ((activeReaders.get(previousKey) ?? 0) > 0) {
        deferredCleanups.set(previousKey, removePrevious);
      } else {
        await removePrevious();
      }
    }
  }

  return {
    read,
    write: (scope: StaffScope, items: T[], now = Date.now()) =>
      queued(scope, () => replace(scope, items, now)),
    update: (scope: StaffScope, change: (items: T[]) => T[] | null, now = Date.now()) =>
      queued(scope, async () => {
        const next = change([...(await read(scope)).items]);
        if (next) await replace(scope, next, now);
      }),
    forget: () => {
      memo = null;
    },
  };
}

const register = shardedList<CachedRecord>("register");

/** Every record in the saved register (unfiltered: callers check age). */
export async function readRegister(scope: StaffScope): Promise<CachedRecord[]> {
  return (await register.read(scope)).items;
}
/** Replace the whole saved register. */
export const writeRegister = register.write;
/** Change the saved register in place; return null to leave it as it is. */
export const updateRegister = register.update;

/** The tag digests list for offline NFC, sharded the same way. */
export function tagStore<T>() {
  return tagList as unknown as ReturnType<typeof shardedList<T>>;
}
const tagList = shardedList<unknown>("tag-index");

/** Tests start each case with nothing remembered in this "process". */
export function resetRegisterMemoForTests(): void {
  register.forget();
  tagList.forget();
}
