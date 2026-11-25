import { beforeEach, describe, expect, it, vi } from "vitest";
import { testCipher } from "./helpers/offline";

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
const secure = new Map<string, string>();
vi.mock("expo-secure-store", () => ({
  setItemAsync: async (k: string, v: string) => void secure.set(k, v),
  getItemAsync: async (k: string) => secure.get(k) ?? null,
  deleteItemAsync: async (k: string) => void secure.delete(k),
}));

let seq = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () => `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`,
}));

const uploadSyncLogBatch = vi.fn();
vi.mock("../src/api", () => ({
  uploadSyncLogBatch: (...args: unknown[]) => uploadSyncLogBatch(...args),
}));

(await import("../src/vault")).setCipher(testCipher());
const scope = await import("../src/scope");
const outbox = await import("../src/outbox");
const syncLogs = await import("../src/sync-log-upload");

const ANA = scope.scopeFor("ana", "https://identipet.example");

beforeEach(() => {
  storage.clear();
  secure.clear();
  uploadSyncLogBatch.mockReset();
  syncLogs.resetSyncLogUploadForTests();
  scope.setActiveScope(ANA);
});

describe("persisting sync-log upload acknowledgements across cold starts (audit item 7)", () => {
  it("does not re-upload unchanged logs after an app restart, and uploads only new changes", async () => {
    uploadSyncLogBatch.mockResolvedValue({ kind: "ok" });

    await outbox.save(
      {
        entity: "scan_event",
        payload: { method: "nfc", outcome: "unresolved_offline" },
      },
      { scope: ANA, clientOperationId: "00000000-0000-4000-8000-000000000001" },
    );

    const firstSent = await syncLogs.sendSyncLogs(ANA, "veterinary_staff", "token-1");
    expect(firstSent).toBe(1);
    expect(uploadSyncLogBatch).toHaveBeenCalledTimes(1);

    // Simulate cold app restart: in-memory map cleared, encrypted vault retained.
    syncLogs.resetSyncLogUploadForTests();

    const afterRestart = await syncLogs.sendSyncLogs(ANA, "veterinary_staff", "token-1");
    expect(afterRestart).toBe(0);
    expect(uploadSyncLogBatch).toHaveBeenCalledTimes(1);

    // Queue one new item: only the new item is uploaded.
    await outbox.save(
      {
        entity: "scan_event",
        payload: { method: "nfc", outcome: "malformed" },
      },
      { scope: ANA, clientOperationId: "00000000-0000-4000-8000-000000000002" },
    );

    const deltaSent = await syncLogs.sendSyncLogs(ANA, "veterinary_staff", "token-1");
    expect(deltaSent).toBe(1);
    expect(uploadSyncLogBatch).toHaveBeenCalledTimes(2);
    expect(uploadSyncLogBatch.mock.calls[1]?.[0]).toHaveLength(1);
    expect(uploadSyncLogBatch.mock.calls[1]?.[0]?.[0]?.entry_id).toBe(
      "00000000-0000-4000-8000-000000000002",
    );
  });
});
