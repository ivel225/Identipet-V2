import { findPossibleDuplicateOwners } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import type { DeviceSimilarOwner } from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/owners/similar?first=&last= — the duplicate warning, for the phone.
 *
 * The console checks a new household's name against the register and warns
 * before a second record is made for somebody already in it. The field app
 * saved straight to its queue with no such check, which is how one household
 * becomes two — and two half-records are worse than one, because each looks
 * complete and neither has all the animals.
 *
 * The same ranking the console uses (`findPossibleDuplicateOwners`), capped at
 * five, returning only what the Owners register already shows every signed-in
 * role: name, address line and barangay. No contact details.
 */

export const dynamic = "force-dynamic";

const LIMIT = 5;
const MAX_LENGTH = 80;

export async function GET(request: NextRequest) {
  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const first = request.nextUrl.searchParams.get("first")?.trim() ?? "";
  const last = request.nextUrl.searchParams.get("last")?.trim() ?? "";

  if (first === "" || last === "" || first.length > MAX_LENGTH || last.length > MAX_LENGTH) {
    return Response.json(
      { error: "invalid", message: "Give a first and a last name." },
      { status: 400 },
    );
  }

  // `exclude`: a household's own record asks this about itself, and must not
  // be told it is a duplicate of itself.
  const exclude = request.nextUrl.searchParams.get("exclude")?.trim() || undefined;
  const matches = await findPossibleDuplicateOwners(first, last, exclude);
  const rows: DeviceSimilarOwner[] = matches.slice(0, LIMIT).map((match) => ({
    id: match.owner.id,
    name: match.owner.fullName,
    address: match.owner.addressLine,
    barangayName: match.owner.barangayName,
    exact: match.exact,
  }));

  return Response.json({ rows }, { headers: { "Cache-Control": "no-store, private" } });
}
