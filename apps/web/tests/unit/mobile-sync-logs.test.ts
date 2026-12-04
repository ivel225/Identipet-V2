// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { SYNC_LOG_PATH, type SyncOperationLog } from "@identipet/domain";

const { getApiViewer, getExplicitViewer, budget } = vi.hoisted(() => ({
  getApiViewer: vi.fn(),
  getExplicitViewer: vi.fn(),
  budget: vi.fn(),
}));
vi.mock("@/lib/session/viewer", () => ({ getApiViewer, getExplicitViewer }));
vi.mock("@/lib/rate-limit/limiter", () => ({ spendRateLimit: budget }));
vi.mock("@/lib/data/source", () => ({ DATA_SOURCE: "fixtures" }));

import { GET, POST } from "@/app/api/sync-logs/route";
import { recordMobileSyncLogs } from "@/lib/reports/mobile-sync-logs";

import { resetStore, store } from "@/lib/data/store";

const staff = {
  active: true,
  role: "field_personnel",
  grants: [],
  profile: { id: "internal-staff-id", displayName: "Staff Name" },
};
const admin = { ...staff, role: "administrator" };
const instant = "2026-11-24T02:00:05.000Z";

function operation(): SyncOperationLog {
  return {
    entry_id: crypto.randomUUID(),
    log_kind: "operation",
    entity: "scan_event",
    status: "pending",
    local_saved_at: instant,
    queued_at: instant,
    latest_attempt_started_at: null,
    latest_attempt_finished_at: null,
    sync_finished_at: null,
    cloud_ack_at: null,
    persisted_at: null,
    attempt_count: 0,
  };
}

function request(body?: unknown, mobile = body !== undefined) {
  return new NextRequest(`https://identipet.test${SYNC_LOG_PATH}`, {
    method: body === undefined ? "GET" : "POST",
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: mobile ? { authorization: "Bearer test-field-session" } : undefined,
  });
}

beforeEach(() => {
  resetStore();
  store().profiles.push({
    ...staff.profile,
    role: "field_personnel",
    active: true,
    createdAt: instant,
  });
  getApiViewer.mockReset().mockResolvedValue(staff);
  getExplicitViewer.mockReset().mockResolvedValue(staff);
  budget.mockReset().mockResolvedValue({ allowed: true });
});

describe("mobile sync log transfer", () => {
  it("enforces the staff budget before reading the upload body", async () => {
    budget.mockResolvedValue({ allowed: false, retryAfterSeconds: 12 });
    const upload = request({ entries: [operation()] });
    const response = await POST(upload);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("12");
    expect(budget).toHaveBeenCalledWith("sync_logs", staff.profile.id);
    expect(upload.bodyUsed).toBe(false);
  });

  it("rejects a body over 64 KiB without a declared length", async () => {
    const upload = request({ entries: [], ignored: "\u00e9".repeat(40_000) });
    expect(upload.headers.get("content-length")).toBeNull();
    expect((await POST(upload)).status).toBe(413);
  });

  it("exports the same log once after retry and updates its confirmed status", async () => {
    const entry = operation();
    expect(await (await POST(request({ entries: [entry] }))).json()).toEqual({ received: 1 });
    const synced = { ...entry, status: "synced", persisted_at: instant, attempt_count: 1 };
    expect((await POST(request({ entries: [synced] }))).status).toBe(200);
    expect((await POST(request({ entries: [synced] }))).status).toBe(200);
    getExplicitViewer.mockResolvedValue(admin);

    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toMatch(/attachment.*\.csv/);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const csv = await response.text();
    const entries = csv.split("\r\n").filter((line) => line.includes(entry.entry_id));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toContain(",scan_event,synced,");
    expect(entries[0]).toContain(instant);
    expect(csv).not.toContain(staff.profile.id);
    expect(csv).toContain(staff.profile.displayName);
  });

  it("refuses non-log data, duplicate IDs in one batch, and unauthorized exports", async () => {
    const entry = operation();
    expect(
      (await POST(request({ entries: [{ ...entry, payload: { name: "Private" } }] }))).status,
    ).toBe(400);
    expect((await POST(request({ entries: [entry, entry] }))).status).toBe(400);
    expect((await POST(request({ entries: [entry] }, false))).status).toBe(401);
    expect((await GET(request())).status).toBe(403);

    getApiViewer.mockResolvedValue({ ...admin, active: false });
    getExplicitViewer.mockResolvedValue({ ...admin, active: false });
    expect((await POST(request({ entries: [entry] }))).status).toBe(401);
    expect((await GET(request())).status).toBe(401);
  });

  it("restricts sync log exports to audit readers and excludes Field Personnel even with a grant", async () => {
    getExplicitViewer.mockResolvedValue({
      ...admin,
      grants: { view_audit_log: false, export_reports: true },
    });
    expect((await GET(request())).status).toBe(403);

    getExplicitViewer.mockResolvedValue({
      ...admin,
      grants: { view_audit_log: true, export_reports: false },
    });
    expect((await GET(request())).status).toBe(200);

    getExplicitViewer.mockResolvedValue({ ...staff, grants: { view_audit_log: true } });
    expect((await GET(request())).status).toBe(403);
  });

  it("exports only matching staff, date and status and escapes a name as text", async () => {
    const profile = store().profiles.find(({ id }) => id === staff.profile.id)!;
    profile.displayName = "=1+1";
    const matching = { ...operation(), status: "failed" as const };
    const wrongStatus = operation();
    const wrongStaff = { ...operation(), status: "failed" as const };
    await recordMobileSyncLogs([matching, wrongStatus], profile.id);
    await recordMobileSyncLogs([wrongStaff], store().profiles[0]!.id);
    getExplicitViewer.mockResolvedValue(admin);

    const response = await GET(
      new NextRequest(
        "https://identipet.test/api/sync-logs?staff=%3D1%2B1&status=failed&from=2000-01-01&to=2099-01-01&page=2",
      ),
    );
    expect(response.status).toBe(200);
    const csv = await response.text();
    expect(csv).toContain(matching.entry_id);
    expect(csv).toContain("\t=1+1");
    expect(csv).not.toContain(wrongStatus.entry_id);
    expect(csv).not.toContain(wrongStaff.entry_id);
    expect(csv).not.toMatch(/profile_id|internal-staff-id|device_id|payload/);
  });

  it("refuses a filter that cannot be honoured", async () => {
    getExplicitViewer.mockResolvedValue(admin);
    for (const query of ["status=unknown", "staff=Ana&staff=Jonas", "device=unknown"]) {
      const response = await GET(new NextRequest("https://identipet.test/api/sync-logs?" + query));
      expect(response.status).toBe(400);
    }
  });

  it("refuses CSV export to a mobile bearer session even for an administrator", async () => {
    getApiViewer.mockResolvedValue(admin);
    getExplicitViewer.mockResolvedValue(admin);

    expect((await GET(request(undefined, true))).status).toBe(401);
    expect(getExplicitViewer).not.toHaveBeenCalled();
    expect((await GET(request())).status).toBe(200);
  });

  it("refuses to return a partial CSV when the matching log exceeds the export bound", async () => {
    await recordMobileSyncLogs(Array.from({ length: 10_001 }, operation), staff.profile.id);
    getExplicitViewer.mockResolvedValue(admin);
    const full = await GET(request());
    expect(full.status).toBe(422);
    expect(await full.json()).toMatchObject({ message: expect.stringContaining("10,000") });
    const restricted = await GET(
      new NextRequest("https://identipet.test" + SYNC_LOG_PATH + "?to=2000-01-01"),
    );
    expect(restricted.status).toBe(200);
    expect((await restricted.text()).trim().split("\r\n")).toHaveLength(1);
  });
});
