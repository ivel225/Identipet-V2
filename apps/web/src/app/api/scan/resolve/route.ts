import { z } from "zod";
import { SCAN_RATE_LIMIT, SlidingWindowRateLimiter } from "@identipet/domain";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import {
  recordRateLimitedScan,
  resolveScan,
  toScanViewer,
  type ScanViewer,
} from "@/lib/scan/resolve";
import type { ScanResolution } from "@identipet/domain";
import { getApiViewer } from "@/lib/session/viewer";
import type { NextRequest } from "next/server";

/**
 * POST /api/scan/resolve — tag resolution for non-browser clients.
 *
 * Exists so the Expo app resolves tags through the same code path as the web
 * app. It is a thin transport wrapper: all decisions live in lib/scan/resolve.
 *
 * ⚠ AUTHENTICATION IS A DEVELOPMENT STAND-IN.
 *
 * There is no real auth yet, so in development this accepts a role header from
 * the mobile client. That is obviously forgeable and is NOT a security model.
 * It is therefore hard-gated: when DEV_SESSION_ENABLED is false — which
 * happens automatically the moment a real database is attached — this endpoint
 * refuses every request rather than falling back to something permissive.
 * Failing closed is the point; there is no env flag that can re-open it.
 *
 * Replaced in Chunk 10 by a Supabase bearer token, at which point the header
 * below is deleted outright.
 */

/*
  One limiter per server process, deliberately module-scoped.

  In-process state is the honest scope for this MVP: there is one Node process
  and no shared cache to put it in. Two consequences are stated here rather
  than discovered in production — a restart forgets every window, and a
  horizontally scaled deployment would give each instance its own allowance,
  multiplying the effective limit by the instance count. Both are acceptable
  for a single-instance pilot and neither is acceptable beyond it, so the
  deployment checklist carries the move to a shared store.
*/
const scanLimiter = new SlidingWindowRateLimiter(SCAN_RATE_LIMIT);

const bodySchema = z.object({
  // Generous bound: real payloads are 45 characters. This only stops someone
  // posting a megabyte of text at the parser.
  payload: z.string().max(512),
});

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

  let parsedBody: unknown;
  try {
    parsedBody = await request.json();
  } catch {
    return Response.json(
      { error: "invalid_json", message: "Request body must be JSON." },
      { status: 400 },
    );
  }

  const body = bodySchema.safeParse(parsedBody);
  if (!body.success) {
    return Response.json(
      { error: "invalid_body", message: "Expected { payload: string }." },
      { status: 400 },
    );
  }

  // A browser session takes precedence; the header is the mobile fallback.
  //
  // getExplicitViewer(), NOT getViewer(): the latter defaults to administrator
  // when no cookie is set, which would serve every unauthenticated caller as
  // an admin. This endpoint must fail closed.
  const viewer: ScanViewer | null = toScanViewer(await getApiViewer(request));

  if (!viewer) {
    return Response.json({ error: "unauthorized", message: "No session." }, { status: 401 });
  }

  /*
    Limit AFTER authentication, keyed by the staff member.

    Keyed by identity rather than by address because the threat is a device in
    the field with a valid session, not an anonymous stranger — an anonymous
    caller is already refused above without touching the database. Keying by IP
    would also punish an entire clinic behind one NAT for one busy handset.

    Placed after the 401 so that refusing a request costs less than serving
    one, and before resolveScan so that a refused request writes no telemetry
    row. Writing one would let the flood being limited fill the audit trail
    anyway, which is most of what the limit is for.
  */
  const budget = scanLimiter.check(viewer.id, Date.now());
  if (!budget.allowed) {
    /*
      One audit row per staff member per window, not one per refused request.

      Recording every refusal would hand the flood the outcome the limit exists
      to prevent — an audit trail too noisy to read. Recording none would let a
      compromised handset hammer the register continuously and leave no trace
      at all, which is not acceptable in a register whose value is that it is
      auditable. The limiter decides which refusals earn a row.
    */
    if (budget.isFirstRefusalInWindow) await recordRateLimitedScan(viewer.id);

    return Response.json(
      { result: "rate_limited", retryAfterSeconds: budget.retryAfterSeconds } satisfies Extract<
        ScanResolution,
        { result: "rate_limited" }
      >,
      {
        status: 429,
        headers: {
          // The header is what a well-behaved HTTP client obeys automatically;
          // the body field is what the scan panel renders to a person.
          "Retry-After": String(budget.retryAfterSeconds),
          "Cache-Control": "no-store",
        },
      },
    );
  }

  const resolution = await resolveScan(body.data.payload, viewer);

  // `unauthorized` is the only outcome that is an HTTP-level refusal. The
  // others are successful answers to "what is this tag" — including "unknown",
  // which the client must be able to distinguish from a network failure.
  const status = resolution.result === "unauthorized" ? 403 : 200;

  return Response.json(resolution, {
    status,
    // Never cache a scan result: it is per-viewer and its permitted fields
    // differ by role.
    headers: { "Cache-Control": "no-store" },
  });
}
