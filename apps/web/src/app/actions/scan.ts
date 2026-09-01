"use server";

import { resolveScan, type ScanResolution } from "@/lib/scan/resolve";
import { getViewer } from "@/lib/session/viewer";

export type { ScanResolution, ScannedPetSummary } from "@/lib/scan/resolve";

/**
 * Web entry point for tag resolution.
 *
 * The logic itself lives in lib/scan/resolve.ts so this Server Action and the
 * /api/scan/resolve endpoint used by the mobile app cannot drift apart. This
 * file is only responsible for turning a web session into a viewer.
 */
export async function resolveTagPayload(payload: string): Promise<ScanResolution> {
  const viewer = await getViewer();
  return resolveScan(
    payload,
    viewer ? { id: viewer.profile.id, role: viewer.role, active: viewer.active } : null,
  );
}
