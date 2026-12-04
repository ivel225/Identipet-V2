import {
  listCapabilityGrants,
  listProfiles,
  listProfilesPage,
  listTrustedDevices,
} from "@/lib/data/repository";
import { readPageQuery } from "@/lib/data/page-request";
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
import {
  DEFAULT_PAGE_SIZE,
  type DeviceUserAction,
  type DeviceUserAdmin,
  type PageMeta,
} from "@identipet/domain";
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

  const paging = readPageQuery(request.nextUrl.searchParams);
  if (paging.requested) {
    const [profilesPage, grants, devices] = await Promise.all([
      listProfilesPage({ page: paging.page, pageSize: paging.pageSize }),
      listCapabilityGrants(),
      listTrustedDevices(),
    ]);
    const visibleIds = new Set(profilesPage.rows.map((p) => p.id));
    const body: DeviceUserAdmin & PageMeta = {
      profiles: profilesPage.rows,
      grants: grants.filter((g) => visibleIds.has(g.profileId)),
      devices: devices.filter((d) => visibleIds.has(d.profileId)),
      total: profilesPage.total,
      page: profilesPage.page,
      pageSize: profilesPage.pageSize,
      pageCount: profilesPage.pageCount,
    };
    return Response.json(body, { headers: NO_STORE });
  }

  const [profiles, grants, devices] = await Promise.all([
    listProfiles(),
    listCapabilityGrants(),
    listTrustedDevices(),
  ]);

  const body: DeviceUserAdmin & PageMeta = {
    profiles,
    grants,
    devices,
    total: profiles.length,
    page: 1,
    pageSize: profiles.length || DEFAULT_PAGE_SIZE,
    pageCount: 1,
  };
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
