import * as SecureStore from "expo-secure-store";
import { AESEncryptionKey, AESSealedData, aesDecryptAsync, aesEncryptAsync } from "expo-crypto";
import { base64Bytes, utf8Decode, utf8Encode } from "./text-bytes";
import type { Cipher } from "./vault";

/**
 * The app's cipher: AES-256-GCM, one key per scope, keys in the Keystore.
 *
 * Kept apart from `vault.ts` so the storage rules can be tested in Node
 * without the native crypto module, which the test runner cannot load.
 */

const keys = new Map<string, Promise<AESEncryptionKey>>();

function keyName(scope: string): string {
  return `identipet.vault.key.${scope}`;
}

function keyFor(scope: string): Promise<AESEncryptionKey> {
  let pending = keys.get(scope);
  if (!pending) {
    pending = (async () => {
      const stored = await SecureStore.getItemAsync(keyName(scope));
      if (stored) return AESEncryptionKey.import(stored, "hex");
      const fresh = await AESEncryptionKey.generate(256);
      await SecureStore.setItemAsync(keyName(scope), await fresh.encoded("hex"));
      return fresh;
    })().catch((error) => {
      keys.delete(scope);
      throw error;
    });
    keys.set(scope, pending);
  }
  return pending;
}

export const keystoreCipher: Cipher = {
  async seal(scope, plaintext) {
    const sealed = await aesEncryptAsync(utf8Encode(plaintext), await keyFor(scope));
    return sealed.combined("base64");
  },
  async open(scope, sealed) {
    const bytes = await aesDecryptAsync(
      AESSealedData.fromCombined(base64Bytes(sealed)),
      await keyFor(scope),
    );
    return utf8Decode(bytes);
  },
  async dropKey(scope) {
    keys.delete(scope);
    await SecureStore.deleteItemAsync(keyName(scope));
  },
};
