import { getApiViewer } from "@/lib/session/viewer";
import { actorFrom } from "@/lib/audit/record";
import { issueTagForActor } from "@/lib/tags/issue";
import { spendRateLimit } from "@/lib/rate-limit/limiter";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { can, tagIssueRequestSchema, type DeviceTagIssued } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/tags/issue — issue a collar tag from the field app.
 *
 * The HTTP twin of the `issueTag` Server Action, which a phone cannot invoke.
 * Both call `issueTagForActor`, so the live-tag rule, the audit entry and the
 * promise that only a digest is stored exist once rather than twice.
 *
 * ## This response carries a secret
 *
 * It is the only response in the system that does. The plaintext payload is
 * returned exactly once, is never stored, and cannot be recovered — so the
 * route is capability-gated, rate-limited, uncacheable, and audited by the
 * function it delegates to.
 *
 * The rate limit is deliberately tighter than scanning. Somebody issuing
 * thirty tags a minute is not provisioning collars at a desk, and the cost of
 * being wrong about that is a stack of tokens that were never written to
 * anything and now sit as live records against real animals.
 */

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "manage_tags")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to manage collar tags." },
      { status: 403 },
    );
  }

  const budget = await spendRateLimit("tag_issue", viewer.profile.id, 1);
  if (!budget.allowed) {
    return Response.json(
      { error: "rate_limited", message: "Too many tags issued. Wait a moment." },
      { status: 429, headers: { "Retry-After": String(budget.retryAfterSeconds) } },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "invalid_body", message: "Send a JSON body." }, { status: 400 });
  }

  const parsed = tagIssueRequestSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "invalid_body", message: "Name the pet this tag is for." },
      { status: 400 },
    );
  }

  const outcome = await issueTagForActor(actorFrom(viewer), parsed.data.petId);

  if (!outcome.ok || !outcome.payload || !outcome.tagId) {
    /*
      409, not 400. The common refusal is "this pet already has a live tag",
      which is a conflict with the register's current state rather than a
      malformed request — and the device should show the message rather than
      retry.
    */
    return Response.json({ error: "refused", message: outcome.message }, { status: 409 });
  }

  const issued: DeviceTagIssued = {
    tagId: outcome.tagId,
    payload: outcome.payload,
    petName: outcome.petName ?? "",
  };

  return Response.json(issued, {
    status: 201,
    // A one-time secret. Never in any cache, shared or private.
    headers: { "Cache-Control": "no-store" },
  });
}
