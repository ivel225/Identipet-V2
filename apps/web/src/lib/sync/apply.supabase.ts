import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { ScanViewer } from "@/lib/scan/resolve";
import type { SyncOperation, SyncOperationOutcome } from "@identipet/domain";

/**
 * Applying queued offline work, in PostgreSQL.
 *
 * One RPC per operation, and that is the whole point. `apply_sync_operation`
 * writes the ledger row and the record it accounts for in a single
 * transaction, so a crash between the two is not a state this code can reach.
 * Composing the same steps here over two PostgREST calls would reintroduce
 * exactly the failure the ledger exists to prevent — see the long comment at
 * the top of migration 007 for which half is lost in each direction.
 *
 * The function runs with INVOKER rights, so `owners_insert`, `pets_insert` and
 * `owners_update` still decide. The entitlement rule for attaching a point to
 * an EXISTING household is `can_view_exact_location`, the same gate the web
 * action uses, evaluated inside the transaction rather than mirrored here.
 */

/** Test helper in the fixture backend; nothing to reset when the ledger is a table. */
export function resetSyncLedger(): void {}

interface ApplyRow {
  status: "applied" | "duplicate" | "rejected";
  entity_id: string | null;
  reason: string | null;
}

/**
 * The household reference, by whichever of the two routes the operation used.
 *
 * Resolution of `ownerClientOperationId` happens in SQL, against the ledger
 * table, so a pet can name the owner_draft operation that creates its
 * household rather than an id the device could not have known offline.
 */
function ownerIdFor(operation: SyncOperation): string | null {
  if (operation.entity === "owner_draft") return null;
  if (operation.entity === "pet_draft") return operation.payload.ownerId ?? null;
  return operation.ownerId ?? null;
}

export async function applyOperation(
  operation: SyncOperation,
  // The actor is `auth.uid()` inside the function, which is the only value the
  // ledger's own policy will accept — a device cannot attribute an entry to
  // somebody else. The viewer stays in the signature so both backends satisfy
  // one contract.
  _viewer: ScanViewer,
): Promise<SyncOperationOutcome> {
  const { clientOperationId } = operation;
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("apply_sync_operation", {
    p_client_operation_id: clientOperationId,
    p_entity: operation.entity,
    p_payload: operation.payload,
    // Consent and capture are recorded at the moment they happened, in the
    // field, not when the queue happened to drain.
    p_captured_at: new Date(operation.capturedAt).toISOString(),
    p_owner_id: ownerIdFor(operation),
    p_owner_client_operation_id:
      operation.entity === "owner_draft" ? null : (operation.ownerClientOperationId ?? null),
  });

  if (error) {
    /*
      Transient, and deliberately reported as such. Nothing was committed —
      the function is one transaction — so the device is free to retry this
      operation and have it actually run. The database's message is not passed
      on: the person reading it is holding a phone in a barangay.
    */
    return {
      clientOperationId,
      status: "failed",
      reason: "The operation could not be applied. It will be retried.",
    };
  }

  const row = (Array.isArray(data) ? data[0] : data) as ApplyRow | undefined;

  if (!row) {
    return {
      clientOperationId,
      status: "failed",
      reason: "The operation could not be applied. It will be retried.",
    };
  }

  if (row.status === "rejected") {
    return {
      clientOperationId,
      status: "rejected",
      reason: row.reason ?? "The operation was refused.",
    };
  }

  if (!row.entity_id) {
    // Unreachable: the function returns an id with every applied and duplicate
    // outcome. Treated as retryable rather than asserted, because the only
    // thing worse than a retry here is telling a device an id it cannot use.
    return {
      clientOperationId,
      status: "failed",
      reason: "The operation could not be applied. It will be retried.",
    };
  }

  return { clientOperationId, status: row.status, entityId: row.entity_id };
}
