import { listUnassignedTags } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import { can, type DeviceTagSummary } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/tags/stock — blank tags waiting to be linked to an animal.
 *
 * The console's Tag Storage page, in the shape a phone can read. It exists
 * because the field app could ISSUE a tag — from the scan screen, when a blank
 * one is tapped — without ever being able to see which ones the office has
 * written and numbered. Somebody holding a bag of collars had to guess.
 *
 * `manage_tags`, the same capability the page needs and the same one
 * `/api/tags/issue` checks before minting a payload. This returns labels and
 * statuses only: a tag's token exists on the chip and as a hash in the
 * database, and no read path anywhere hands one back.
 */

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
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

  const tags = await listUnassignedTags();

  const rows: DeviceTagSummary[] = tags.map((tag) => ({
    id: tag.id,
    label: tag.label ?? `Tag ${tag.id.slice(0, 8)}`,
    status: tag.status,
    issuedAt: tag.issuedAt,
  }));

  return Response.json({ rows }, { headers: { "Cache-Control": "no-store, private" } });
}
