import { can } from "@/lib/domain/capabilities";
import type { Capability } from "@/lib/domain/types";
import { getViewer, type SessionViewer } from "./viewer";

/**
 * Server-side entitlement check for a route.
 *
 * This is the second of three layers, not the only one:
 *   1. Navigation omits links the viewer cannot use — a courtesy.
 *   2. This check refuses the route even when reached by direct URL.
 *   3. Row Level Security refuses the DATA regardless of how it was requested.
 *
 * Layer 3 is the one that actually protects anything. Layers 1 and 2 exist so
 * users get a clear refusal instead of an empty screen.
 */
export async function requireCapability(
  capability: Capability,
): Promise<{ allowed: boolean; viewer: SessionViewer | null }> {
  const viewer = await getViewer();
  if (!viewer) return { allowed: false, viewer: null };
  return { allowed: can(viewer, capability), viewer };
}
