import { rejectCrossSiteMutation } from "@/lib/http/csrf";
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

  const parsed = syncReceiptRequestSchema.safeParse(await request.json().catch(() => null));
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
