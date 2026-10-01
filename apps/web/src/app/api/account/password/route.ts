import { createClient } from "@/lib/supabase/server";
import { actorFrom, record } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import { fieldErrorsFrom, passwordChangeSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/account/password — change your own password, from the field app.
 *
 * Gated on nothing but being signed in, because it can only ever act on the
 * caller: the change is made with the caller's OWN access token, so there is
 * no account id to pass and none to get wrong.
 *
 * That is also why this route does not reuse `changeOwnPassword` from the
 * write layer. That one builds its client from the browser's cookies, which a
 * phone does not have — it would act on nobody, or on whoever the server
 * happened to be. The token comes off this request instead.
 *
 * It exists because the app told people to do something they could not: an
 * administrator creating an account is shown a one-time password and told the
 * staff member should change it, and on a phone there was nowhere to.
 */

export const dynamic = "force-dynamic";

function bearer(request: NextRequest): string | null {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
}

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const token = bearer(request);
  if (!token) {
    /*
      The development role header is not a credential and cannot change a
      password. Said plainly rather than failing somewhere deeper.
    */
    return Response.json(
      {
        error: "unauthorized",
        message: "Sign in with your account before changing your password.",
      },
      { status: 401 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "invalid_json", message: "Request body must be JSON." },
      { status: 400 },
    );
  }

  const parsed = passwordChangeSchema.safeParse({
    newPassword: typeof body.newPassword === "string" ? body.newPassword : "",
    confirmPassword: typeof body.confirmPassword === "string" ? body.confirmPassword : "",
  });

  if (!parsed.success) {
    return Response.json(
      {
        error: "invalid",
        message: "Check the highlighted fields.",
        fieldErrors: fieldErrorsFrom(parsed.error),
      },
      { status: 400 },
    );
  }

  const supabase = await createClient(token);
  const { error } = await supabase.auth.updateUser({ password: parsed.data.newPassword });

  if (error) {
    /*
      Keyed on the code, not the sentence: the auth service commits to
      `same_password`, and is free to reword the message in any release.
    */
    const same = error.code === "same_password";
    return Response.json(
      {
        error: "refused",
        message: same
          ? "That is already your password. Choose a different one."
          : "That password could not be set.",
      },
      { status: 422 },
    );
  }

  await record({
    actor: actorFrom(viewer),
    action: "user.password_changed",
    entityTable: "profiles",
    entityId: viewer.profile.id,
    reason: "The account holder changed their own password.",
    // Nothing about the password itself, in either direction.
    changes: [{ field: "password", before: null, after: "changed" }],
  });

  return Response.json(
    {
      message:
        "Your password has been changed. Other devices signed in as you have been signed out.",
    },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
