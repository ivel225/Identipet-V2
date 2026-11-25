import AsyncStorage from "@react-native-async-storage/async-storage";
import { scopeId, type StaffScope } from "./scope";
import { serialise } from "./serial";

/**
 * Encrypted storage per staff account and deployment.
 *
 * One AES-256-GCM key per scope, held in the Android Keystore (SecureStore);
 * the sealed values live in app storage under `identipet.vault.<scope>.<name>`.
 * Deleting a scope's key makes everything sealed under it unreadable, which is
 * how a sign-out removes read copies without having to trust that every value
 * was found and deleted.
 *
 * Each value is ONE AsyncStorage item, written with one `setItem`. That single
 * write is the unit of durability the outbox relies on: a captured record and
 * its pending operation are the same item in the same value, so a crash leaves
 * either both or neither.
 *
 * ## Unreadable values
 *
 * A value that will not decrypt or parse is never silently replaced. Its sealed
 * bytes are copied, still sealed, to `<name>.unreadable.<time>` first, and the
 * read reports `unreadable` so the caller can tell the person. Only then may a
 * new write take the original name. The copy is under the same key and the
 * same wipe rules as the original — preserving it does not widen who can read it.
 */

export interface Cipher {
  seal(scope: string, plaintext: string): Promise<string>;
  open(scope: string, sealed: string): Promise<string>;
  /** Forget the scope's key. Everything sealed under it becomes unreadable. */
  dropKey(scope: string): Promise<void>;
}

let cipher: Cipher | null = null;

/** Tests install a transparent cipher; the app uses the Keystore one. */
export function setCipher(next: Cipher | null): void {
  cipher = next;
}

async function activeCipher(): Promise<Cipher> {
  if (!cipher) {
    const { keystoreCipher } = await import("./vault-keystore");
    cipher = keystoreCipher;
  }
  return cipher;
}

const PREFIX = "identipet.vault.";
const SCOPES_KEY = "identipet.vault.scopes.v1";

function itemKey(scope: string, name: string): string {
  return `${PREFIX}${scope}.${name}`;
}

export type VaultRead<T> =
  | { kind: "empty" }
  | { kind: "ok"; value: T }
  /** Present but unusable. Preserved at `preservedAs` before anything else. */
  | { kind: "unreadable"; preservedAs: string | null };

async function knownScopes(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(SCOPES_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

const indexLocks = new Map<string, Promise<unknown>>();

function withIndexLock<R>(key: string, work: () => Promise<R>): Promise<R> {
  const run = (indexLocks.get(key) ?? Promise.resolve()).then(work);
  indexLocks.set(
    key,
    run.then(
      () => undefined,
      () => undefined,
    ),
  );
  return run;
}

function rememberScope(id: string): Promise<void> {
  return withIndexLock("__scopes", async () => {
    const scopes = await knownScopes();
    if (scopes.includes(id)) return;
    scopes.push(id);
    await AsyncStorage.setItem(SCOPES_KEY, JSON.stringify(scopes));
  });
}

/** Names written per scope, so a wipe can find them without listing all keys. */
async function namesOf(scope: string): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(itemKey(scope, "__names"));
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((s): s is string => typeof s === "string") : [];
  } catch {
    return [];
  }
}

function rememberName(scope: string, name: string): Promise<void> {
  return withIndexLock(scope, async () => {
    const names = await namesOf(scope);
    if (names.includes(name)) return;
    names.push(name);
    await AsyncStorage.setItem(itemKey(scope, "__names"), JSON.stringify(names));
  });
}

export async function vaultRead<T>(scope: StaffScope, name: string): Promise<VaultRead<T>> {
  const id = scopeId(scope);
  const key = itemKey(id, name);
  let sealed: string | null;
  try {
    sealed = await AsyncStorage.getItem(key);
  } catch {
    return { kind: "unreadable", preservedAs: null };
  }
  if (sealed === null) return { kind: "empty" };

  try {
    const text = await (await activeCipher()).open(id, sealed);
    return { kind: "ok", value: JSON.parse(text) as T };
  } catch {
    const preservedAs = `${name}.unreadable.${Date.now()}`;
    try {
      await AsyncStorage.setItem(itemKey(id, preservedAs), sealed);
      await rememberName(id, preservedAs);
      await AsyncStorage.removeItem(key);
      return { kind: "unreadable", preservedAs };
    } catch {
      // Could not preserve: leave the original exactly where it is.
      return { kind: "unreadable", preservedAs: null };
    }
  }
}

export async function vaultWrite(scope: StaffScope, name: string, value: unknown): Promise<void> {
  const id = scopeId(scope);
  const sealed = await (await activeCipher()).seal(id, JSON.stringify(value));
  await rememberScope(id);
  await rememberName(id, name);
  await AsyncStorage.setItem(itemKey(id, name), sealed);
}

export async function vaultRemove(scope: StaffScope, name: string): Promise<void> {
  await AsyncStorage.removeItem(itemKey(scopeId(scope), name));
}

/** Names preserved after a failed read, for the Queue screen to report. */
export async function unreadableNames(scope: StaffScope): Promise<string[]> {
  return (await namesOf(scopeId(scope))).filter((n) => n.includes(".unreadable."));
}

/**
 * Remove values for a scope. `keep` names survive (unsent work); the key is
 * dropped only when nothing is kept, since kept values still need it.
 */
export async function vaultWipe(
  scope: StaffScope | string,
  keep: (name: string) => boolean = () => false,
): Promise<void> {
  const id = typeof scope === "string" ? scope : scopeId(scope);
  await withIndexLock(id, async () => {
    const names = await namesOf(id);
    const kept = names.filter(keep);
    for (const name of names) {
      if (!kept.includes(name)) await AsyncStorage.removeItem(itemKey(id, name));
    }
    if (kept.length === 0) {
      await AsyncStorage.removeItem(itemKey(id, "__names"));
      await (await activeCipher()).dropKey(id);
      await withIndexLock("__scopes", async () => {
        const scopes = (await knownScopes()).filter((s) => s !== id);
        await AsyncStorage.setItem(SCOPES_KEY, JSON.stringify(scopes));
      });
    } else {
      await AsyncStorage.setItem(itemKey(id, "__names"), JSON.stringify(kept));
    }
  });
}

/** Every scope that has stored anything, for wiping read copies of the others. */
export async function vaultScopes(): Promise<string[]> {
  return knownScopes();
}

/**
 * Serialised read-modify-write on one named list per scope.
 *
 * `change` receives the current list (empty when nothing is stored) and
 * mutates it in place; its return is what `mutate` resolves to. An unreadable
 * value is preserved first and then treated as empty, and `onUnreadable` is
 * told. If it could not be preserved, the write is refused.
 */
export function vaultMutator<T>(
  name: string,
  onUnreadable?: (scope: StaffScope, preservedAs: string | null) => void,
) {
  const lanes = new Map<string, ReturnType<typeof serialise<T>>>();

  return function mutate<R>(scope: StaffScope, change: (items: T[]) => R | Promise<R>): Promise<R> {
    const id = scopeId(scope);
    let lane = lanes.get(id);
    if (!lane) {
      lane = serialise<T>(
        async () => {
          const read = await vaultRead<T[]>(scope, name);
          if (read.kind === "ok") return Array.isArray(read.value) ? read.value : [];
          if (read.kind === "unreadable") {
            onUnreadable?.(scope, read.preservedAs);
            if (read.preservedAs === null) {
              throw new Error("Stored data could not be read or preserved.");
            }
          }
          return [];
        },
        (items) => vaultWrite(scope, name, items),
      );
      lanes.set(id, lane);
    }
    return lane(change);
  };
}
