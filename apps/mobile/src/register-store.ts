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

interface Manifest {
  set: "a" | "b";
  shards: number;
  savedAt: number;
}

/** A list kept across shards under one name. See the notes above. */
function shardedList<T>(name: string) {
  const manifestName = `${name}.v1`;
  const shardName = (set: "a" | "b", i: number) => `${name}.${set}.${i}`;
  let memo: { scope: string; generation: number; set: string; items: T[] } | null = null;
  const tails = new Map<string, Promise<unknown>>();

  async function manifestOf(scope: StaffScope): Promise<Manifest | null> {
    const read = await vaultRead<Manifest>(scope, manifestName);
    return read.kind === "ok" ? read.value : null;
  }

  async function read(scope: StaffScope): Promise<{ items: T[]; savedAt: number | null }> {
    const manifest = await manifestOf(scope);
    if (!manifest) return { items: [], savedAt: null };
    const id = scopeId(scope);
    const generation = currentGeneration();
    const setKey = `${manifest.set}:${manifest.savedAt}`;
    if (memo && memo.scope === id && memo.generation === generation && memo.set === setKey) {
      return { items: memo.items, savedAt: manifest.savedAt };
    }
    const items: T[] = [];
    for (let i = 0; i < manifest.shards; i++) {
      const shard = await vaultRead<T[]>(scope, shardName(manifest.set, i));
      // A missing or unreadable shard means the set is not whole: show nothing
      // rather than a list with a silent hole in it.
      if (shard.kind !== "ok" || !Array.isArray(shard.value)) return { items: [], savedAt: null };
      items.push(...shard.value);
    }
    memo = { scope: id, generation, set: setKey, items };
    return { items, savedAt: manifest.savedAt };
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
    memo = null;
    const previous = await manifestOf(scope);
    const set: "a" | "b" = previous?.set === "a" ? "b" : "a";
    const shards = Math.ceil(items.length / SHARD_SIZE);
    for (let i = 0; i < shards; i++) {
      await vaultWrite(scope, shardName(set, i), items.slice(i * SHARD_SIZE, (i + 1) * SHARD_SIZE));
    }
    // The switch: until this write lands, readers still see the previous set.
    await vaultWrite(scope, manifestName, { set, shards, savedAt: now } satisfies Manifest);
    memo = null;
    if (previous) {
      for (let i = 0; i < previous.shards; i++) {
        await vaultRemove(scope, shardName(previous.set, i)).catch(() => undefined);
      }
    }
    // Leftovers of this set from an earlier, larger write.
    for (let i = shards; ; i++) {
      const stale = await vaultRead(scope, shardName(set, i));
      if (stale.kind === "empty") break;
      await vaultRemove(scope, shardName(set, i)).catch(() => undefined);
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
