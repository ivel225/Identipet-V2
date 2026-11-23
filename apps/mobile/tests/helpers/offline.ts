import type { Cipher } from "../../src/vault";

/**
 * Shared doubles for the offline-storage tests.
 *
 * `vi.mock` has to sit in each test file (it is hoisted there), so the files
 * mock AsyncStorage with a Map and expo-crypto with `uuid()` below; this module
 * holds the parts that are plain code.
 */

/** Valid v4 UUIDs that count up, so assertions can name them. */
export function uuid(n: number): string {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/**
 * A transparent cipher with real per-scope keys: a value sealed under one
 * scope does not open under another, and dropping a scope's key makes its
 * values unreadable — the two properties the vault relies on.
 */
export function testCipher(): Cipher & { keys: Set<string> } {
  const keys = new Set<string>();
  return {
    keys,
    async seal(scope, plaintext) {
      keys.add(scope);
      return `${scope}:${Buffer.from(plaintext, "utf8").toString("base64")}`;
    },
    async open(scope, sealed) {
      if (!keys.has(scope)) throw new Error("no key");
      const [owner, body] = sealed.split(":");
      if (owner !== scope || body === undefined) throw new Error("wrong key");
      return Buffer.from(body, "base64").toString("utf8");
    },
    async dropKey(scope) {
      keys.delete(scope);
    },
  };
}

export const OWNER_PAYLOAD = {
  firstName: "Field",
  middleName: "",
  lastName: "Capture",
  contactNumber: "09171234567",
  email: "",
  addressLine: "Purok 3",
  barangayId: "",
} as const;

export function petPayload(name = "Bantay") {
  return {
    name,
    species: "dog",
    breed: "",
    sex: "male",
    color: "",
    birthDate: "",
    distinguishingMarks: "",
  } as const;
}

/** A fetch double for /api/sync that answers each operation with `answer`. */
export function syncServer(
  answer: (op: { clientOperationId: string; entity: string }, index: number) => unknown,
  options: { persistedAt?: string; profileId?: string } = {},
) {
  const calls: { url: string; ops: { clientOperationId: string; entity: string }[] }[] = [];
  const fetchMock = async (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as {
      operations?: { clientOperationId: string; entity: string }[];
    };
    const ops = body.operations ?? [];
    calls.push({ url, ops });
    return {
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => ({
        outcomes: ops.map((op, index) => ({
          index,
          clientOperationId: op.clientOperationId,
          ...(answer(op, index) as object),
        })),
      }),
    };
  };
  return { fetchMock, calls, ...options };
}

export function applied(
  entityId: string,
  profileId = "ana",
  persistedAt = "2026-11-23T04:00:00.000Z",
) {
  return { status: "applied", entityId, persistedAt, profileId };
}
