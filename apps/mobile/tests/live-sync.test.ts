import { beforeAll, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";
import { randomUUID as nodeUUID } from "node:crypto";

/**
 * The phone's own outbox and timing code against a REAL server and database.
 *
 * Skipped unless `IDENTIPET_LIVE_URL` is set, so `pnpm test` never needs a
 * stack. To run it (local only, synthetic seeded accounts):
 *
 *   npx supabase start && npx supabase db reset --local
 *   (apps/web) pnpm build && IDENTIPET_DATA_SOURCE=supabase pnpm start --port 3300
 *   (apps/mobile) IDENTIPET_LIVE_URL=http://localhost:3300 npx vitest run tests/live-sync.test.ts
 *
 * It signs in as the seeded field officer (password from the repo's e2e-db
 * support file — a local seed, not a secret), captures a household, its animal
 * and an unresolved offline scan through `outbox.save`, drains them with
 * `outbox.drain`, replays the batch as if every acknowledgment had been lost,
 * and measures a reconnect run around it with `sync-runs`.
 */

const BASE = process.env.IDENTIPET_LIVE_URL;
const live = BASE ? describe : describe.skip;

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => nodeUUID() }));

const EMAIL = "jonas.uy@cdo.local";
const PASSWORD = "identipet-local";

let token = "";
let profileId = "";
let barangayId = "";

live("phone outbox against the real database", () => {
  beforeAll(async () => {
    (await import("../src/vault")).setCipher(testCipher());
    const signIn = await fetch(`${BASE}/api/auth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ grant: "password", email: EMAIL, password: PASSWORD }),
    });
    expect(signIn.status).toBe(200);
    const session = (await signIn.json()) as { accessToken: string; profileId: string };
    token = session.accessToken;
    profileId = session.profileId;
    const barangays = await fetch(`${BASE}/api/barangays`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    barangayId = ((await barangays.json()) as { rows: { id: string }[] }).rows[0]!.id;
  }, 60_000);

  it("captures, syncs with receipts, replays without duplicates, and times the run", async () => {
    const ob = await import("../src/outbox");
    const runs = await import("../src/sync-runs");
    const scope = { profileId, deployment: BASE! };
    const suffix = Date.now().toString(36);

    const household = await ob.save(
      {
        entity: "owner_draft",
        payload: {
          firstName: "Live",
          middleName: "",
          lastName: `Phone${suffix}`,
          contactNumber: "",
          email: "",
          addressLine: "",
          barangayId,
        },
      },
      { scope },
    );
    const pet = await ob.save(
      {
        entity: "pet_draft",
        ownerClientOperationId: household.clientOperationId,
        payload: {
          name: `Bantay${suffix}`,
          species: "dog",
          breed: "",
          sex: "male",
          color: "",
          birthDate: "",
          distinguishingMarks: "",
        },
      } as never,
      { scope },
    );
    const scan = await ob.save(
      { entity: "scan_event", payload: { method: "nfc", outcome: "unresolved_offline" } },
      { scope },
    );
    const ids = [household, pet, scan].map((s) => s.clientOperationId);

    // A confirmed offline → reachable transition opens the run with all three.
    let items = (await ob.snapshot(scope)).items;
    await runs.observe(scope, "offline", items);
    const opened = await runs.observe(scope, "reachable", items);
    expect(opened?.members.sort()).toEqual([...ids].sort());

    const result = await ob.drain({
      scope,
      baseUrl: BASE!,
      role: "field_personnel",
      accessToken: token,
      requireCredential: true,
    });
    expect(result.attempted).toBe(3);

    items = (await ob.snapshot(scope)).items;
    for (const id of ids) {
      const item = items.find((i) => i.operation.clientOperationId === id)!;
      expect(item.state, `${item.operation.entity}: ${item.lastError ?? ""}`).toBe("synced");
      expect(item.receipt?.profileId).toBe(profileId);
      expect(Date.parse(item.receipt!.persistedAt!)).toBeGreaterThan(0);
      expect(item.attempts).toBe(1);
    }
    const first = new Map(items.map((i) => [i.operation.clientOperationId, i.receipt!]));

    const [run] = await runs.update(scope, items, true);
    expect(run?.status).toBe("complete");
    expect(run?.quality).toBe("measured");
    expect(run!.delayMs!).toBeGreaterThanOrEqual(0);

    // Every acknowledgment "lost": the same batch again must create nothing new.
    const replay = await fetch(`${BASE}/api/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ operations: items.map((i) => i.operation) }),
    });
    expect(replay.status).toBe(200);
    const outcomes = ((await replay.json()) as { outcomes: Record<string, string>[] }).outcomes;
    for (const outcome of outcomes) {
      const before = first.get(outcome.clientOperationId!)!;
      expect(outcome.status).toBe("duplicate");
      expect(outcome.entityId).toBe(before.entityId);
      expect(outcome.persistedAt).toBe(before.persistedAt);
    }

    // And the receipt lookup agrees, for this account only.
    const lookup = await fetch(`${BASE}/api/sync/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ clientOperationIds: ids }),
    });
    const receipts = ((await lookup.json()) as { receipts: Record<string, string>[] }).receipts;
    expect(receipts.every((r) => r.status === "applied")).toBe(true);

    // The household and its animal are linked in the register.
    const owner = await fetch(
      `${BASE}/api/owners/${first.get(household.clientOperationId)!.entityId}`,
      {
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    const detail = (await owner.json()) as { pets: { id: string }[] };
    expect(detail.pets.map((p) => p.id)).toContain(first.get(pet.clientOperationId)!.entityId);

    console.log(
      JSON.stringify(runs.summarise(run!, items)),
      "\nreconnect delay:",
      runs.describeDelay(runs.summarise(run!, items)),
    );
  }, 120_000);
});
