"use server";

import { resolveScan, type ScanResolution } from "@/lib/scan/resolve";
import { getExplicitViewer } from "@/lib/session/viewer";

export type { ScanResolution, ScannedPetSummary } from "@/lib/scan/resolve";

/**
 * Web entry point for tag resolution.
 *
 * The logic itself lives in lib/scan/resolve.ts so this Server Action and the
 * /api/scan/resolve endpoint used by the mobile app cannot drift apart. This
 * file is only responsible for turning a web session into a viewer.
 */
export async function resolveTagPayload(payload: string): Promise<ScanResolution> {
  /*
    getExplicitViewer, not getViewer.

    A Server Action is a POST endpoint. getViewer() falls back to administrator
    when no cookie is set — harmless while rendering a page for someone who has
    just arrived, and not harmless on something that mutates. Two API routes
    were found serving the whole register to anonymous callers for exactly this
    reason; actions are the same shape with writes attached.

    A real browser always has the cookie by the time it can submit anything:
    proxy.ts mints it on the navigation that delivered the form.
  */
  const viewer = await getExplicitViewer();
  return resolveScan(
    payload,
    viewer ? { id: viewer.profile.id, role: viewer.role, active: viewer.active } : null,
  );
}
