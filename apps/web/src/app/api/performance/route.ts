import { recordPerformanceAttempts } from "@/lib/data/writes";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { performanceUploadSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/performance — timed scan attempts, collected automatically.
 *
 * The console and the field app time every real scan and send each finished
 * attempt here in small batches. Any ACTIVE member of staff's device may send
 * them; the server stamps the sender's ROLE, never the person. Reading them
 * back is `export_reports`, on the Reports page and `/api/performance/export`.
 *
 * The body is validated field by field against a fixed schema — timestamps,
 * durations, a status, a short error code — so nothing else can ride in on
 * it: no names, no tag codes, no record ids, no free text. A batch resent after
 * a lost reply is harmless; an attempt already stored is skipped.
 */

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" };

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: "bad_request", message: "The body was not JSON." },
      { status: 400, headers: NO_STORE },
    );
  }

  const parsed = performanceUploadSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "bad_request", message: "One or more attempts were not in the expected shape." },
      { status: 400, headers: NO_STORE },
    );
  }

  // The sender's role only — never the person (migration 047).
  const stored = await recordPerformanceAttempts(parsed.data.attempts, viewer.role);
  return Response.json(
    { received: parsed.data.attempts.length, stored },
    { status: 200, headers: NO_STORE },
  );
}
