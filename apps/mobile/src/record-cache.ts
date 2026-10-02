import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from "expo-crypto";

/**
 * A saved copy of the records opened recently, for streets with no signal.
 *
 * Record screens showed "No connection" in a dead spot even for the household
 * opened ten minutes earlier — the moment a field officer most needs it is the
 * moment the network is gone. This keeps the last records opened, so that one
 * still opens, clearly marked as a saved copy.
 *
 * It is a privacy trade-off, and the limits are what make it acceptable:
 *
 *   * ENCRYPTED. A household record carries a name and a phone number. Each
 *     entry is sealed with AES-256-GCM under a key held in the Android
 *     Keystore (SecureStore), so the copy in app storage is unreadable without
 *     this app on this phone. Coordinates are never in a record to begin with.
 *   * SMALL. The thirty most recently opened records, no more — a working
 *     memory of today's street, not a copy of the register.
 *   * SHORT-LIVED. Seven days, then it is dropped unread.
 *   * PER PERSON. Wiped on sign-out and on every sign-in, so the next person
 *     to use a shared phone never sees the last one's households.
 *
 * Only an OFFLINE failure falls back to it. A refusal or a 404 means the record
 * is gone or no longer this person's to see, and the saved copy is evicted.
 */

const STORE_KEY = "identipet.records.v1";
const KEY_NAME = "identipet.records.key.v1";
const MAX_ENTRIES = 30;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type RecordKind = "pet" | "owner";

interface Entry {
  savedAt: number;
  /** IV, ciphertext and tag, base64. */
  sealed: string;
}

type Index = Record<string, Entry>;

let keyPromise: Promise<AESEncryptionKey> | null = null;

/** The device's cache key: made once, kept in the Keystore. */
function cacheKey(): Promise<AESEncryptionKey> {
  keyPromise ??= (async () => {
    const stored = await SecureStore.getItemAsync(KEY_NAME);
    if (stored) return AESEncryptionKey.import(stored, "hex");
    const fresh = await AESEncryptionKey.generate(256);
    await SecureStore.setItemAsync(KEY_NAME, await fresh.encoded("hex"));
    return fresh;
  })().catch((error) => {
    keyPromise = null;
    throw error;
  });
  return keyPromise;
}

async function readIndex(): Promise<Index> {
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : {};
    return parsed && typeof parsed === "object" ? (parsed as Index) : {};
  } catch {
    return {};
  }
}

async function writeIndex(index: Index): Promise<void> {
  await AsyncStorage.setItem(STORE_KEY, JSON.stringify(index));
}

/** Drop expired entries, then the oldest beyond the cap. */
export function pruneIndex(index: Index, now: number): Index {
  const live = Object.entries(index)
    .filter(([, entry]) => now - entry.savedAt < MAX_AGE_MS)
    .sort((a, b) => b[1].savedAt - a[1].savedAt)
    .slice(0, MAX_ENTRIES);
  return Object.fromEntries(live);
}

/** Keep a copy of a record just read from the server. Never throws. */
export async function rememberRecord(kind: RecordKind, id: string, data: unknown): Promise<void> {
  try {
    const key = await cacheKey();
    const sealed = await aesEncryptAsync(utf8Encode(JSON.stringify(data)), key);
    const index = await readIndex();
    index[`${kind}:${id}`] = { savedAt: Date.now(), sealed: await sealed.combined("base64") };
    await writeIndex(pruneIndex(index, Date.now()));
  } catch {
    // A copy that could not be kept is a convenience lost, not an error.
  }
}

/** The saved copy, if there is a fresh one. Never throws. */
export async function recallRecord<T>(
  kind: RecordKind,
  id: string,
): Promise<{ data: T; savedAt: number } | null> {
  try {
    const entry = (await readIndex())[`${kind}:${id}`];
    if (!entry || Date.now() - entry.savedAt >= MAX_AGE_MS) return null;
    const key = await cacheKey();
    const bytes = await aesDecryptAsync(AESSealedData.fromCombined(base64Bytes(entry.sealed)), key);
    return { data: JSON.parse(utf8Decode(bytes)) as T, savedAt: entry.savedAt };
  } catch {
    return null;
  }
}

/**
 * Every fresh saved copy of one kind, newest first. Never throws.
 *
 * What the Pets and Owners lists offer when the register cannot be reached:
 * without it a saved copy was only reachable from the record screen, and with
 * no signal there is no list to open a record from.
 */
export async function savedRecords<T>(
  kind: RecordKind,
): Promise<{ id: string; data: T; savedAt: number }[]> {
  try {
    const prefix = `${kind}:`;
    const entries = Object.entries(pruneIndex(await readIndex(), Date.now())).filter(([name]) =>
      name.startsWith(prefix),
    );
    if (entries.length === 0) return [];

    const key = await cacheKey();
    const records: { id: string; data: T; savedAt: number }[] = [];
    for (const [name, entry] of entries) {
      try {
        const bytes = await aesDecryptAsync(
          AESSealedData.fromCombined(base64Bytes(entry.sealed)),
          key,
        );
        records.push({
          id: name.slice(prefix.length),
          data: JSON.parse(utf8Decode(bytes)) as T,
          savedAt: entry.savedAt,
        });
      } catch {
        // One unreadable copy does not hide the rest.
      }
    }
    return records;
  } catch {
    return [];
  }
}

/** Drop one record — it was refused or is gone. */
export async function forgetRecord(kind: RecordKind, id: string): Promise<void> {
  try {
    const index = await readIndex();
    delete index[`${kind}:${id}`];
    await writeIndex(index);
  } catch {
    // Nothing to do.
  }
}

/** Drop every saved record. On sign-out and sign-in. */
export async function forgetAllRecords(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORE_KEY);
  } catch {
    // Nothing to do.
  }
}

/**
 * Base64 to bytes, for opening a sealed entry.
 *
 * `fromCombined` is typed to take a base64 string, but on Android the native
 * side refuses one ("Value is a string, expected an Object") — so every copy
 * was written and none could be read back. Bytes it does take.
 */
export function base64Bytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/*
  UTF-8 by hand. The AES calls take bytes or base64, and a household name in
  the Philippines is as likely to carry an ñ as not — so the conversion must be
  real UTF-8, not the Latin-1 that btoa() would silently assume.
*/
export function utf8Encode(text: string): Uint8Array {
  const out: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x80) out.push(code);
    else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 63));
    else if (code < 0x10000)
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    else
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 63),
        0x80 | ((code >> 6) & 63),
        0x80 | (code & 63),
      );
  }
  return Uint8Array.from(out);
}

export function utf8Decode(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i]!;
    let code: number;
    if (b < 0x80) {
      code = b;
      i += 1;
    } else if (b < 0xe0) {
      code = ((b & 31) << 6) | (bytes[i + 1]! & 63);
      i += 2;
    } else if (b < 0xf0) {
      code = ((b & 15) << 12) | ((bytes[i + 1]! & 63) << 6) | (bytes[i + 2]! & 63);
      i += 3;
    } else {
      code =
        ((b & 7) << 18) |
        ((bytes[i + 1]! & 63) << 12) |
        ((bytes[i + 2]! & 63) << 6) |
        (bytes[i + 3]! & 63);
      i += 4;
    }
    text += String.fromCodePoint(code);
  }
  return text;
}
