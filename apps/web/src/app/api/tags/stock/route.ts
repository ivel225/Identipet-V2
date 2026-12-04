import { issueStockTagForActor } from "@/lib/tags/issue";
import { actorFrom } from "@/lib/audit/record";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { readPageQuery } from "@/lib/data/page-request";
import { listUnassignedTags, listUnassignedTagsPage } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import { can, DEFAULT_PAGE_SIZE, type DeviceTagSummary, type PageMeta } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/tags/stock — blank tags waiting to be linked to an animal.
 *
 * The console's Tag storage page, in the shape a phone can read. It exists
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

function toDeviceTagSummaries(
  tags: Awaited<ReturnType<typeof listUnassignedTags>>,
): DeviceTagSummary[] {
  return tags.map((tag) => ({
    id: tag.id,
    label: tag.label ?? `Tag ${tag.id.slice(0, 8)}`,
    status: tag.status,
    issuedAt: tag.issuedAt,
  }));
}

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

  const paging = readPageQuery(request.nextUrl.searchParams);
  if (paging.requested) {
    const result = await listUnassignedTagsPage({ page: paging.page, pageSize: paging.pageSize });
    const body: { rows: DeviceTagSummary[]; readyCount: number } & PageMeta = {
      rows: toDeviceTagSummaries(result.rows),
      readyCount: result.readyCount,
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
      pageCount: result.pageCount,
    };
    return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
  }

  const rows = toDeviceTagSummaries(await listUnassignedTags());
  const body: { rows: DeviceTagSummary[]; readyCount: number } & PageMeta = {
    rows,
    readyCount: rows.filter((tag) => tag.status === "active").length,
    total: rows.length,
    page: 1,
    pageSize: rows.length || DEFAULT_PAGE_SIZE,
    pageCount: 1,
  };
  return Response.json(body, { headers: { "Cache-Control": "no-store, private" } });
}

/**
 * POST /api/tags/stock — number a blank tag as stock, for the field app.
 *
 * The console's "write a blank tag" step, which the device could not reach: it
 * could only issue a tag already bound to an animal, so a bag of blank collars
 * could not be numbered in the field.
 *
 * The payload is returned ONCE and stored only as a SHA-256. The tag belongs to
 * no animal until somebody links it by its printed ID, and counts as `active`
 * only once it has been scanned back — see /api/tags/confirm.
 */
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

  const outcome = await issueStockTagForActor(actorFrom(viewer));
  if (!outcome.ok) {
    return Response.json({ error: "failed", message: outcome.message }, { status: 422 });
  }

  return Response.json(
    { tagId: outcome.tagId, label: outcome.label ?? null, payload: outcome.payload },
    { status: 201, headers: { "Cache-Control": "no-store, private" } },
  );
}
