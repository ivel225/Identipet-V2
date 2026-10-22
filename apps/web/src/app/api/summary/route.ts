import { getDashboardCounts, listRecentScans, listRegistrationCounts } from "@/lib/data/repository";
import { getApiViewer } from "@/lib/session/viewer";
import {
  parseRegistrationYear,
  pilotDateOf,
  pilotToday,
  summariseRegistrations,
  type DeviceRegisterCounts,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * GET /api/summary — the five numbers the dashboard opens with.
 *
 * The HTTP twin of what the dashboard page computes for itself. A page is
 * rendered on the server and handed to a browser as HTML; a phone has no way
 * to ask for that, so the numbers need a door of their own.
 *
 * ## Why this one needs no capability
 *
 * Because counts are not records. Every signed-in member of staff sees these
 * on the dashboard already — including field personnel, whose own version of
 * that page shows the same totals — and there is no row here to be entitled
 * to. What it does need is an ACTIVE viewer, which is the check that stops a
 * deactivated account and a revoked device from reading anything at all.
 *
 * ## Why it is not rate limited
 *
 * It writes nothing. The limiters in this codebase guard the paths that leave
 * a trace or mint a secret — scanning writes telemetry, syncing writes
 * records, issuing a tag returns a plaintext payload — and a counter that
 * costs five aggregates is not one of them. The map routes, which are far
 * more sensitive than this, are unlimited for the same reason.
 */

export const dynamic = "force-dynamic";

const WEEK = 7;

/**
 * Scans per day, oldest first, named on the pilot's clock.
 *
 * Lifted from the dashboard page rather than invented: the phone's sparkline
 * and the console's are the same drawing of the same week, and two
 * implementations of "which day was that scan on" is exactly the kind of thing
 * that quietly disagrees across a midnight boundary.
 *
 * The pilot's zone keeps no daylight saving, so a day there is always
 * 86,400,000 ms.
 */
function scansPerDay(scans: { occurredAt: string }[], days: number): number[] {
  const now = Date.now();
  const keys = Array.from({ length: days }, (_, i) =>
    pilotToday(now - (days - 1 - i) * 86_400_000),
  );

  const counts = new Map(keys.map((key) => [key, 0]));
  for (const scan of scans) {
    const day = pilotDateOf(scan.occurredAt);
    if (day && counts.has(day)) counts.set(day, (counts.get(day) ?? 0) + 1);
  }

  return keys.map((key) => counts.get(key) ?? 0);
}

export async function GET(request: NextRequest) {
  /*
    getApiViewer, never getViewer. The latter falls back to administrator when
    nothing is set, which on a route answers a caller carrying no credential.
  */
  const viewer = await getApiViewer(request);

  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  const year =
    parseRegistrationYear(request.nextUrl.searchParams.get("year")) ??
    Number(pilotToday().slice(0, 4));

  const [counts, scans, registrationRows] = await Promise.all([
    getDashboardCounts(),
    listRecentScans(200),
    listRegistrationCounts(),
  ]);

  const body: DeviceRegisterCounts = {
    owners: counts.owners,
    pets: counts.pets,
    activeTags: counts.activeTags,
    pendingVerification: counts.pendingVerification,
    scansToday: counts.scansToday,
    scansThisWeek: scansPerDay(scans, WEEK),
    // The dashboard's "Recent scans": the same five rows, the same fields.
    recentScans: scans.slice(0, 5).map(({ id, occurredAt, result, source }) => ({
      id,
      occurredAt,
      result,
      source,
    })),
    registrations: summariseRegistrations(registrationRows, year),
  };

  return Response.json(body, {
    // Small, cheap, and about the register's live state. Never cached.
    headers: { "Cache-Control": "no-store, private" },
  });
}
