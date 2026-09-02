import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import { toScanViewer, type ScanViewer } from "@/lib/scan/resolve";
import { applyBatch } from "@/lib/sync/apply";
import { getApiViewer } from "@/lib/session/viewer";
import { SYNC_RATE_LIMIT, SlidingWindowRateLimiter, syncRequestSchema } from "@identipet/domain";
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

/*
  One limiter per server process, with the same single-instance caveat as the
  scan endpoint: a restart forgets every window, and a horizontally scaled
  deployment would give each instance its own allowance. The deployment
  checklist carries the move to a shared store.
*/
const syncLimiter = new SlidingWindowRateLimiter(SYNC_RATE_LIMIT);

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

  /*
    Charged per OPERATION, not per request.

    The per-request cap of fifty bounds one request and not the rate: a device
    can post fifty-operation batches forever. What is being limited here is
    records created, so a batch costs what it actually costs — which also stops
    a limit counted in requests from letting fifty records through for the
    price of one, and from penalising a device that batches efficiently.

    Refusing is safe for captured data. The outbox treats any non-2xx as
    transient, backs the whole batch off and drops nothing, so a device meeting
    this limit retries rather than losing a household somebody walked to.
  */
  const cost = parsed.data.operations.length;
  const budget = syncLimiter.check(viewer.id, Date.now(), cost);
  if (!budget.allowed) {
    return Response.json(
      {
        error: "rate_limited",
        message: "Too many operations. The queue will retry automatically.",
        retryAfterSeconds: budget.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          "Retry-After": String(budget.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const outcomes = await applyBatch(parsed.data.operations, viewer);

  return Response.json({ outcomes }, { status: 200, headers: { "Cache-Control": "no-store" } });
}
