import "server-only";

import { persistedAtUtc } from "./persisted-at";
import { createClient } from "@/lib/supabase/server";
import {
  projectScanIdentification,
  type ScanIdentification,
  type ScanViewer,
} from "@/lib/scan/resolve";
import type {
  NfcTag,
  SyncEntity,
  SyncOperation,
  SyncOperationOutcome,
  SyncReceipt,
  SyncRejectedReasonCode,
  SyncRetryableReasonCode,
} from "@identipet/domain";

type ApplyRow =
  | ({ status: "applied" | "duplicate"; entity_id: string; persisted_at: string } & ReceiptDetails)
  | {
      status: "rejected";
      reason: string;
      reason_code: SyncRejectedReasonCode;
      current_version: number | null;
    }
  | { status: "failed"; reason: string; reason_code: SyncRetryableReasonCode };

interface ReceiptDetails {
  version: number | null;
  identification: {
    result: ScanIdentification["result"];
    pet_id: string | null;
    tag_status: NfcTag["status"] | null;
    tag_label: string | null;
    revoked_reason: string | null;
  } | null;
}

async function projectReceiptDetails(row: ReceiptDetails, viewer: ScanViewer) {
  const identification = row.identification;
  return {
    ...(row.version != null ? { version: row.version } : {}),
    ...(identification
      ? {
          identification: await projectScanIdentification(
            {
              result: identification.result,
              petId: identification.pet_id,
              tag: {
                status: identification.tag_status,
                label: identification.tag_label,
                revokedReason: identification.revoked_reason,
              },
            },
            viewer,
          ),
        }
      : {}),
  };
}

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

  const targetId =
    "baseVersion" in operation
      ? "petId" in operation
        ? operation.petId
        : operation.ownerId
      : null;
  const { data, error } = await supabase.rpc("apply_sync_operation_v2", {
    p_client_operation_id: clientOperationId,
    p_entity: operation.entity,
    p_payload: operation.payload,
    p_captured_at: new Date(operation.capturedAt).toISOString(),
    p_owner_id: ownerId ?? null,
    p_owner_client_operation_id:
      "ownerClientOperationId" in operation ? (operation.ownerClientOperationId ?? null) : null,
    p_target_id: targetId,
    p_base_version: "baseVersion" in operation ? operation.baseVersion : null,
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
      ...(row.current_version != null ? { currentVersion: row.current_version } : {}),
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
    ...(await projectReceiptDetails(row, viewer)),
  };
}

interface ReceiptRow extends ReceiptDetails {
  client_operation_id: string;
  entity_id: string;
  persisted_at: string;
  entity: SyncEntity;
}

export async function lookupReceipts(ids: string[], viewer: ScanViewer): Promise<SyncReceipt[]> {
  if (!ids.length) return [];
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("lookup_sync_receipts_v2", {
    p_client_operation_ids: ids,
  });
  if (error) throw new Error("Sync receipt lookup failed.");

  const byId = new Map(((data ?? []) as ReceiptRow[]).map((row) => [row.client_operation_id, row]));
  return Promise.all(
    ids.map(async (clientOperationId): Promise<SyncReceipt> => {
      const row = byId.get(clientOperationId.toLowerCase());
      if (!row) return { clientOperationId, status: "not_found" };
      return {
        clientOperationId,
        status: "applied",
        entityId: row.entity_id,
        persistedAt: persistedAtUtc(row.persisted_at),
        entity: row.entity,
        ...(await projectReceiptDetails(row, viewer)),
      };
    }),
  );
}
