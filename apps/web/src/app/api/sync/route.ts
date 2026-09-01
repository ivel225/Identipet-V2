import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import { toScanViewer, type ScanViewer } from "@/lib/scan/resolve";
import { applyBatch } from "@/lib/sync/apply";
import { getApiViewer } from "@/lib/session/viewer";
import { syncRequestSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/sync — drain a device's offline outbox.
 *
 * Idempotent by contract: replaying a batch returns `duplicate` for anything
 * already applied and creates nothing. See lib/sync/apply.ts for why that is
 * non-negotiable rather than defensive.
 *
 * ⚠ Same development-stand-in authentication as /api/scan/resolve, with the
 * same hard gate: when DEV_SESSION_ENABLED is false this refuses everything
 * rather than falling back to something permissive. It uses
 * getExplicitViewer(), NOT getViewer() — the latter defaults to administrator
 * when no cookie is present, which would let an unauthenticated caller write
 * records.
 */

export async function POST(request: NextRequest) {
  if (!DEV_SESSION_ENABLED) {
    return Response.json(
      {
        error: "not_implemented",
        message: "This endpoint requires authenticated access, which is not configured yet.",
      },
      { status: 501 },
    );
  }

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return Response.json(
      { error: "invalid_json", message: "Request body must be JSON." },
      { status: 400 },
    );
  }

  const parsed = syncRequestSchema.safeParse(raw);
  if (!parsed.success) {
    return Response.json(
      {
        error: "invalid_body",
        message: "Expected { operations: SyncOperation[] } with between 1 and 50 operations.",
      },
      { status: 400 },
    );
  }

  const viewer: ScanViewer | null = toScanViewer(await getApiViewer(request));

  if (!viewer) {
    return Response.json({ error: "unauthorized", message: "No session." }, { status: 401 });
  }

  const outcomes = applyBatch(parsed.data.operations, viewer);

  return Response.json({ outcomes }, { status: 200, headers: { "Cache-Control": "no-store" } });
}
