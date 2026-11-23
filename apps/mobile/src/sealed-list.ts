import AsyncStorage from "@react-native-async-storage/async-storage";
import type { StaffScope } from "./scope";
import { vaultRead, vaultWrite } from "./vault";

/**
 * A list stored sealed on the device, for the queues shared between accounts.
 *
 * The photograph, tag-link and offline-tag queues hold several officers' unsent
 * work at once: each item carries its owner, and only that owner sends it or
 * sees it in the Queue (queue-owner.ts). They used to be plain JSON in app
 * storage. They are now sealed with AES-256-GCM under a device key in the
 * Keystore (vault.ts), like the outbox, so nothing in them — photograph file
 * paths, tag labels, operation ids, officer names — is readable from app
 * storage without this app on this phone.
 *
 * The first read moves an existing plain list into the sealed one and only
 * then removes the plain key, so a crash in between re-runs the move and loses
 * nothing. A value that will not open is preserved by the vault, never dropped.
 */

/** The device's own scope for shared queues. Not an account. */
export const DEVICE_SCOPE: StaffScope = { profileId: "device", deployment: "device:local" };

export function sealedList<T>(name: string, legacyKey: string) {
  let moved: Promise<void> | null = null;

  async function moveLegacy(): Promise<void> {
    const raw = await AsyncStorage.getItem(legacyKey);
    if (raw === null) return;
    let items: unknown;
    try {
      items = JSON.parse(raw);
    } catch {
      // Not readable as a list: keep the bytes, sealed, and start clean.
      await vaultWrite(DEVICE_SCOPE, `${name}.unreadable.${Date.now()}`, raw);
      await AsyncStorage.removeItem(legacyKey);
      return;
    }
    const current = await vaultRead<T[]>(DEVICE_SCOPE, name);
    const existing = current.kind === "ok" && Array.isArray(current.value) ? current.value : [];
    const legacy = Array.isArray(items) ? (items as T[]) : [];
    // A move interrupted after its write and re-run must not double an item.
    const idOf = (item: T) => (item as { id?: unknown })?.id;
    const have = new Set<unknown>(existing.map(idOf).filter((id) => id !== undefined));
    const fresh = legacy.filter((item) => idOf(item) === undefined || !have.has(idOf(item)));
    await vaultWrite(DEVICE_SCOPE, name, [...existing, ...fresh]);
    await AsyncStorage.removeItem(legacyKey);
  }

  /*
    Checked on every access (one key lookup, normally empty), not once per
    process, so a plain list that appears later — a downgrade and upgrade, or a
    restore from backup — is still moved rather than ignored.
  */
  async function ensureMoved(): Promise<void> {
    moved ??= moveLegacy()
      .catch(() => undefined) // left in place; tried again next time
      .finally(() => {
        moved = null;
      });
    await moved;
  }

  /*
    Set when the stored list could not be read AND its bytes could not be
    preserved elsewhere: the original is still under its name, so a write
    would replace the only copy. Writes are refused until a read succeeds or
    the vault manages to preserve it — the outbox's rule (vault.ts).
  */
  let blocked = false;

  return {
    async read(): Promise<T[]> {
      await ensureMoved();
      const result = await vaultRead<T[]>(DEVICE_SCOPE, name);
      blocked = result.kind === "unreadable" && result.preservedAs === null;
      return result.kind === "ok" && Array.isArray(result.value) ? result.value : [];
    },
    async write(items: T[]): Promise<void> {
      await ensureMoved();
      if (blocked) {
        throw new Error("The stored queue could not be read or preserved; not overwriting it.");
      }
      await vaultWrite(DEVICE_SCOPE, name, items);
    },
  };
}
