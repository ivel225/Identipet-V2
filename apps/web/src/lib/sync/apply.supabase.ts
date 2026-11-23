import "server-only";

import { persistedAtUtc } from "./persisted-at";
import { createClient } from "@/lib/supabase/server";
import type { ScanViewer } from "@/lib/scan/resolve";
import type {
  SyncEntity,
  SyncOperation,
  SyncOperationOutcome,
  SyncReceipt,
  SyncRejectedReasonCode,
  SyncRetryableReasonCode,
} from "@identipet/domain";

type ApplyRow =
  | { status: "applied"; entity_id: string; persisted_at: string }
  | { status: "duplicate"; entity_id: string; persisted_at: string }
  | { status: "rejected"; reason: string; reason_code: SyncRejectedReasonCode }
  | { status: "failed"; reason: string; reason_code: SyncRetryableReasonCode };

export async function applyOperation(
  operation: SyncOperation,
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const { clientOperationId } = operation;
  const supabase = await createClient();
  const ownerId =
    operation.entity === "pet_draft"
      ? operation.payload.ownerId
      : operation.entity === "household_location"
        ? operation.ownerId
        : null;

  const { data, error } = await supabase.rpc("apply_sync_operation_with_receipt", {
    p_client_operation_id: clientOperationId,
    p_entity: operation.entity,
    p_payload: operation.payload,
    p_captured_at: new Date(operation.capturedAt).toISOString(),
    p_owner_id: ownerId ?? null,
    p_owner_client_operation_id:
      "ownerClientOperationId" in operation ? (operation.ownerClientOperationId ?? null) : null,
  });

  // A transport failure may leave the commit uncertain. A retry uses the same ID.
  const row = (Array.isArray(data) ? data[0] : data) as ApplyRow | undefined;
  const unconfirmed = {
    clientOperationId,
    status: "failed",
    reasonCode: "server_error",
    reason: "The operation could not be confirmed. It will be retried.",
  } as const;
  if (error || !row) return unconfirmed;
  if (row.status === "rejected") {
    return {
      clientOperationId,
      status: row.status,
      reason: row.reason,
      reasonCode: row.reason_code,
    };
  }
  if (row.status === "failed") {
    return {
      clientOperationId,
      status: row.status,
      reason: row.reason,
      reasonCode: row.reason_code,
    };
  }
  if (!row.entity_id || !row.persisted_at) return unconfirmed;

  return {
    clientOperationId,
    status: row.status,
    entityId: row.entity_id,
    persistedAt: persistedAtUtc(row.persisted_at),
    profileId: viewer.id,
  };
}

interface ReceiptRow {
  client_operation_id: string;
  entity_id: string;
  persisted_at: string;
  entity: SyncEntity;
}

export async function lookupReceipts(ids: string[], _viewer: ScanViewer): Promise<SyncReceipt[]> {
  if (!ids.length) return [];
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("lookup_sync_receipts", {
    p_client_operation_ids: ids,
  });
  if (error) throw new Error("Sync receipt lookup failed.");

  const byId = new Map(((data ?? []) as ReceiptRow[]).map((row) => [row.client_operation_id, row]));
  return ids.map((clientOperationId) => {
    const row = byId.get(clientOperationId.toLowerCase());
    if (!row) return { clientOperationId, status: "not_found" };
    return {
      clientOperationId,
      status: "applied",
      entityId: row.entity_id,
      persistedAt: persistedAtUtc(row.persisted_at),
      entity: row.entity,
    };
  });
}
