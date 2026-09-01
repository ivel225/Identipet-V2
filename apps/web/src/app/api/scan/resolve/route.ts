import { z } from "zod";
import { PROFILES } from "@/lib/data/fixtures";
import { DEV_SESSION_ENABLED } from "@/lib/data/source";
import { resolveScan, toScanViewer, type ScanViewer } from "@/lib/scan/resolve";
import { getExplicitViewer } from "@/lib/session/viewer";
import type { NextRequest } from "next/server";
import { DEV_ROLE_HEADER, type UserRole } from "@identipet/domain";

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

const bodySchema = z.object({
  // Generous bound: real payloads are 45 characters. This only stops someone
  // posting a megabyte of text at the parser.
  payload: z.string().max(512),
});

const VALID_ROLES: readonly UserRole[] = ["administrator", "veterinary_staff", "field_personnel"];

function devViewerFromHeader(request: NextRequest): ScanViewer | null {
  const raw = request.headers.get(DEV_ROLE_HEADER);
  if (!raw) return null;
  if (!(VALID_ROLES as readonly string[]).includes(raw)) return null;

  // Attribute to the seeded profile for that role, so scans and syncs from the
  // mobile client are still traceable to someone.
  const profile = PROFILES.find((x) => x.role === raw);
  if (!profile) return null;

  return { id: profile.id, role: profile.role, active: true };
}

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
  const viewer: ScanViewer | null =
    toScanViewer(await getExplicitViewer()) ?? devViewerFromHeader(request);

  if (!viewer) {
    return Response.json({ error: "unauthorized", message: "No session." }, { status: 401 });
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
