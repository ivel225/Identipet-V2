import { DATA_SOURCE } from "@/lib/data/source";
import type { ScanViewer } from "@/lib/scan/resolve";
import * as fixtures from "./apply.fixtures";
import * as supabase from "./apply.supabase";
import {
  syncOperationSchema,
  type SyncOperation,
  type SyncOperationOutcome,
  type SyncReceipt,
} from "@identipet/domain";
import { z } from "zod";

/**
 * Applying queued offline operations. The seam between sync and its backend.
 *
 * Two implementations satisfy one contract, as everywhere else:
 *
 *   * `apply.fixtures.ts` — in-memory, with a Map standing in for the ledger.
 *   * `apply.supabase.ts` — one RPC per operation, ledger and record written
 *     in the same transaction.
 *
 * The database location function records its own redacted audit entry inside
 * the same transaction as the write. Sync must not add a second entry after
 * the operation returns, because a retry would turn one field capture into two
 * audit events.
 */

export { resetSyncLedger } from "./apply.fixtures";

function backend() {
  return DATA_SOURCE === "supabase" ? supabase : fixtures;
}

export const simulatedReceipts = DATA_SOURCE === "fixtures";

export async function lookupReceipts(ids: string[], viewer: ScanViewer): Promise<SyncReceipt[]> {
  return backend().lookupReceipts(ids, viewer);
}

const operationIdSchema = z.uuid();
type BatchItem = { operation: SyncOperation } | { invalid: SyncOperationOutcome };

export function parseBatch(operations: unknown[]): BatchItem[] {
  return operations.map((raw, index) => {
    const parsed = syncOperationSchema.safeParse(raw);
    if (parsed.success) return { operation: parsed.data };

    const id = operationIdSchema.safeParse(
      raw && typeof raw === "object" && "clientOperationId" in raw ? raw.clientOperationId : null,
    );
    const fieldErrors = payloadFieldErrors(parsed.error);
    return {
      invalid: {
        clientOperationId: id.success ? id.data : "",
        index,
        status: "rejected",
        reasonCode: "invalid_payload",
        // A missing or "unknown" sex is the refusal staff can fix themselves,
        // so it is named; anything else keeps the contract message.
        reason: fieldErrors?.sex?.[0] ?? "This operation does not match the sync contract.",
        ...(fieldErrors ? { fieldErrors } : {}),
      },
    };
  });
}

/** Errors on `payload.<field>`, keyed by field, for the device's fix-and-resend. */
function payloadFieldErrors(error: z.ZodError): Record<string, string[]> | undefined {
  const fields: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const [root, field] = issue.path;
    if (root !== "payload" || typeof field !== "string") continue;
    (fields[field] ??= []).push(issue.message);
  }
  return Object.keys(fields).length > 0 ? fields : undefined;
}

export async function applyOperation(
  operation: SyncOperation,
  viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  try {
    return await backend().applyOperation(operation, viewer);
  } catch {
    return {
      clientOperationId: operation.clientOperationId,
      status: "failed",
      reasonCode: "server_error",
      reason: "The operation could not be confirmed. It will be retried.",
    };
  }
}

export async function applyBatch(
  items: BatchItem[],
  viewer: ScanViewer,
): Promise<SyncOperationOutcome[]> {
  const ownerIndexes = new Map<string, number[]>();
  for (const [index, item] of items.entries()) {
    if ("operation" in item && item.operation.entity === "owner_draft") {
      const id = item.operation.clientOperationId.toLowerCase();
      ownerIndexes.set(id, [...(ownerIndexes.get(id) ?? []), index]);
    }
  }

  const outcomes: SyncOperationOutcome[] = [];
  for (const [index, item] of items.entries()) {
    if ("invalid" in item) {
      outcomes.push(item.invalid);
      continue;
    }

    const { operation } = item;
    let outcome = await applyOperation(operation, viewer);
    if (
      outcome.status === "rejected" &&
      outcome.reasonCode === "invalid_reference" &&
      "ownerClientOperationId" in operation &&
      operation.ownerClientOperationId
    ) {
      const parents = ownerIndexes.get(operation.ownerClientOperationId.toLowerCase()) ?? [];
      // The database has no receipt for the parent yet. Distinguish a parent
      // in this batch from a missing or rejected reference.
      if (parents.some((parent) => parent > index)) {
        outcome = {
          clientOperationId: operation.clientOperationId,
          status: "failed",
          reasonCode: "parent_pending",
          reason: "Waiting for the household registration.",
        };
      } else if (parents.some((parent) => outcomes[parent]?.status === "failed")) {
        outcome = {
          clientOperationId: operation.clientOperationId,
          status: "failed",
          reasonCode: "parent_retryable",
          reason: "The household registration will be retried first.",
        };
      }
    }
    outcomes.push({ ...outcome, index });
  }
  return outcomes;
}
