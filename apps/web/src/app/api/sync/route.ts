import { ServerTiming } from "@/lib/perf/server-timing";
import { toScanViewer, type ScanViewer } from "@/lib/scan/resolve";
import { applyBatch, parseBatch, simulatedReceipts } from "@/lib/sync/apply";
import { getApiViewer } from "@/lib/session/viewer";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { syncRequestSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/sync — drain a device's offline outbox.
 *
 * Idempotent by contract: replaying a batch returns `duplicate` for anything
 * already applied and creates nothing. See lib/sync/apply.ts for why that is
 * non-negotiable rather than defensive.
 *
 * Same authentication as /api/scan/resolve: `Authorization: Bearer <token>`
 * from Supabase Auth, verified against the auth server on every request, with
 * the forgeable dev-role header surviving only in fixtures mode where there is
 * no real data to reach.
 *
 * It uses getApiViewer, NOT getViewer — the latter defaults to administrator
 * when no cookie is present, which on this endpoint would let an
 * unauthenticated caller write records into the register.
 */

/*
  One limiter per server process, with the same single-instance caveat as the
  scan endpoint: a restart forgets every window, and a horizontally scaled
  deployment would give each instance its own allowance. The deployment
  checklist carries the move to a shared store.
*/
export async function POST(request: NextRequest) {
  // The server's share of this request, for performance timing (`Server-Timing`).
  const timing = new ServerTiming();
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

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

  const viewer: ScanViewer | null = toScanViewer(await timing.db(getApiViewer(request)));

  if (!viewer?.active) {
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
  const items = parseBatch(parsed.data.operations);
  const cost = items.length;
  const budget = await timing.db(spendRateLimit("sync", viewer.id, cost));
  if (!budget.allowed) {
    return Response.json(
      {
        error: "rate_limited",
        message: "Too many operations. The queue will retry automatically.",
        retryAfterSeconds: budget.retryAfterSeconds,
        outcomes: items.map((item, index) =>
          "invalid" in item
            ? item.invalid
            : {
                clientOperationId: item.operation.clientOperationId,
                index,
                status: "failed",
                reasonCode: "rate_limited",
                reason: "The queue will retry automatically.",
              },
        ),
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

  const outcomes = await timing.db(applyBatch(items, viewer));

  return timing.apply(
    Response.json(simulatedReceipts ? { outcomes, simulated: true } : { outcomes }, {
      status: 200,
      headers: { "Cache-Control": "no-store" },
    }),
  );
}
