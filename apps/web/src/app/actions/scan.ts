"use server";

import { resolveScan, type ScanResolution } from "@/lib/scan/resolve";
import { getExplicitViewer } from "@/lib/session/viewer";
import { ServerTiming } from "@/lib/perf/server-timing";
import type { ServerSplit } from "@identipet/domain";

export type { ScanResolution, ScannedPetSummary } from "@/lib/scan/resolve";

/**
 * Web entry point for tag resolution.
 *
 * The logic itself lives in lib/scan/resolve.ts so this Server Action and the
 * /api/scan/resolve endpoint used by the mobile app cannot drift apart. This
 * file is only responsible for turning a web session into a viewer.
 */
/**
 * The answer, and the server's share of producing it for scan performance. A
 * Server Action cannot set a `Server-Timing` header the browser can read, so
 * the split travels in the result instead. It times the action's own work —
 * Next's handling either side of it falls into the network share.
 */
export type TimedScanResolution = ScanResolution & { serverTiming?: ServerSplit };

export async function resolveTagPayload(payload: string): Promise<TimedScanResolution> {
  const timing = new ServerTiming();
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
  const viewer = await timing.db(getExplicitViewer());
  const resolution = await timing.db(
    resolveScan(
      payload,
      viewer ? { id: viewer.profile.id, role: viewer.role, active: viewer.active } : null,
    ),
  );
  return { ...resolution, serverTiming: timing.split() };
}
