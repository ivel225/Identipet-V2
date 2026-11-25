import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { readBoundedJson } from "@/lib/http/bounded-json";
import { toScanViewer } from "@/lib/scan/resolve";
import { getApiViewer } from "@/lib/session/viewer";
import { lookupReceipts, simulatedReceipts } from "@/lib/sync/apply";
import { syncReceiptRequestSchema } from "@identipet/domain";
import type { NextRequest } from "next/server";

const noStore = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = toScanViewer(await getApiViewer(request));
  if (!viewer?.active) {
    return Response.json({ error: "unauthorized" }, { status: 401, headers: noStore });
  }

  const body = await readBoundedJson(request, 16_384);
  if (body.kind === "too_large") {
    return Response.json({ error: "payload_too_large" }, { status: 413, headers: noStore });
  }
  const parsed = syncReceiptRequestSchema.safeParse(body.kind === "ok" ? body.data : null);
  if (!parsed.success) {
    return Response.json({ error: "invalid_body" }, { status: 400, headers: noStore });
  }

  try {
    const receipts = await lookupReceipts(parsed.data.clientOperationIds, viewer);
    return Response.json(simulatedReceipts ? { receipts, simulated: true } : { receipts }, {
      headers: noStore,
    });
  } catch {
    return Response.json({ error: "server_error" }, { status: 503, headers: noStore });
  }
}
