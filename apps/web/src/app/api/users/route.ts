import { listCapabilityGrants, listProfiles, listTrustedDevices } from "@/lib/data/repository";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import {
  adminChangeRole,
  adminClearCapability,
  adminCreateAccount,
  adminGuard,
  adminResetPassword,
  adminRevokeDevice,
  adminSetActive,
  adminSetCapability,
} from "@/lib/users/admin";
import type { DeviceUserAction, DeviceUserAdmin } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * /api/users — staff administration, for the field app.
 *
 * GET is the console's /users page: every account, exception and device.
 * POST performs one action, named in the body, through `@/lib/users/admin` —
 * the SAME functions the console's server actions call, so the self-lockout
 * guards, the reasons and the audit entries cannot differ between the two
 * apps. This route only translates JSON in and out.
 *
 * A created account or a reset password comes back once, in `oneTimeSecret`,
 * and is never stored by this application — hence no-store on every answer.
 */

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store, private" };

const ACTIONS = {
  role: adminChangeRole,
  active: adminSetActive,
  grant: adminSetCapability,
  clear: adminClearCapability,
  revoke_device: adminRevokeDevice,
  create: adminCreateAccount,
  reset: adminResetPassword,
} satisfies Record<DeviceUserAction, unknown>;

/** 401 for no live session, 403 for a session without manage_users. */
function refusalStatus(viewer: { active: boolean } | null): number {
  return viewer && viewer.active ? 403 : 401;
}

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);
  const refused = adminGuard(viewer);
  if (refused)
    return Response.json({ error: "refused", ...refused }, { status: refusalStatus(viewer) });

  const [profiles, grants, devices] = await Promise.all([
    listProfiles(),
    listCapabilityGrants(),
    listTrustedDevices(),
  ]);

  const body: DeviceUserAdmin = { profiles, grants, devices };
  return Response.json(body, { headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  const refused = adminGuard(viewer);
  if (refused || !viewer) {
    const state = refused ?? { status: "error" as const, message: "Your session is not active." };
    return Response.json({ error: "refused", ...state }, { status: refusalStatus(viewer) });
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

  const action = ACTIONS[body.action as DeviceUserAction];
  if (!action) {
    return Response.json(
      { error: "invalid", message: "Say which staff action to perform." },
      { status: 400 },
    );
  }

  const result = await action(viewer, body);

  if (result.status === "success") return Response.json(result, { headers: NO_STORE });
  return Response.json(
    { error: result.fieldErrors ? "invalid" : "refused", ...result },
    { status: result.fieldErrors ? 400 : 422, headers: NO_STORE },
  );
}
