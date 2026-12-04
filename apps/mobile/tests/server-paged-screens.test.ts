// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArchiveScreen } from "../src/screens/ArchiveScreen";
import { AuditScreen } from "../src/screens/AuditScreen";
import { DueScreen } from "../src/screens/DueScreen";
import { ReportsScreen } from "../src/screens/ReportsScreen";
import { TagStorageScreen } from "../src/screens/TagStorageScreen";

/**
 * The screens that used to fetch a whole list and cut pages on the phone:
 * each now asks the server for the page the pager is on. Due and Reports take
 * their barangay list from the phone's saved copy, and Tag Storage shows tags
 * numbered on this phone before they have synced.
 */

const m = vi.hoisted(() => ({
  fetchDue: vi.fn(),
  fetchArchive: vi.fn(),
  fetchAudit: vi.fn(),
  fetchBarangayList: vi.fn(),
  fetchSummary: vi.fn(),
  stockPage: vi.fn(),
  barangays: [
    { id: "b1", name: "Carmen" },
    { id: "b2", name: "Macasandig" },
  ],
}));

const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);
vi.mock("react-native", () => ({ View: passChildren, AppState: {}, Linking: {} }));
vi.mock("expo-file-system", () => ({ File: class {}, Paths: { cache: "" } }));
vi.mock("expo-sharing", () => ({ isAvailableAsync: async () => false, shareAsync: vi.fn() }));
vi.mock("../src/components/text", () => ({ Text: passChildren }));
vi.mock("../src/components/ui", () => ({
  Badge: passChildren,
  Banner: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement("section", { "data-banner": title }, title, children),
  Button: ({ label }: { label: string }) => React.createElement("button", {}, label),
  Card: passChildren,
  CardTitle: passChildren,
  EmptyState: ({ title }: { title: string }) => React.createElement("div", {}, title),
  Field: () => null,
  Hint: passChildren,
  List: passChildren,
  ListRow: ({ title, meta }: { title: string; meta?: string | null }) =>
    React.createElement("div", { "data-row": title }, title, " ", meta),
  PageHeader: passChildren,
  SectionLabel: passChildren,
  VaccinationBadge: () => null,
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/components/select", () => ({
  Select: ({ label, options }: { label: string; options: { id: string; label: string }[] }) =>
    React.createElement(
      "select",
      { "aria-label": label },
      options.map((o) => React.createElement("option", { key: o.id, value: o.id }, o.label)),
    ),
}));
vi.mock("../src/components/page-footer", () => ({
  PageFooter: ({
    page,
    pageCount,
    total,
    onPage,
  }: {
    page: number;
    pageCount: number;
    total: number;
    onPage: (page: number) => void;
  }) =>
    React.createElement(
      "nav",
      { "data-footer": true },
      `page ${page} of ${pageCount}, ${total} in all`,
      pageCount > 1
        ? Array.from({ length: pageCount }, (_, i) =>
            React.createElement(
              "button",
              { key: i, onClick: () => onPage(i + 1) },
              `Go to ${i + 1}`,
            ),
          )
        : null,
    ),
}));
vi.mock("../src/components/tag-assign", () => ({ TagAssign: () => null }));
vi.mock("../src/barangay-list", () => ({
  useBarangayList: () => ({ data: { rows: m.barangays } }),
}));
vi.mock("../src/stock-cache", () => ({
  stockPageWithLocal: m.stockPage,
  savedAgo: () => "2 hours",
}));
vi.mock("../src/api", () => ({
  fetchDue: m.fetchDue,
  fetchArchive: m.fetchArchive,
  fetchAudit: m.fetchAudit,
  fetchBarangayList: m.fetchBarangayList,
  fetchSummary: m.fetchSummary,
  downloadReport: vi.fn(),
  actOnTag: vi.fn(),
  renameTagId: vi.fn(),
}));
const token = async () => "test-token";
vi.mock("../src/use-session", () => ({
  useSession: () => ({
    scope: null,
    token,
    session: { profileId: "staff", displayName: "Test staff" },
  }),
}));
vi.mock("../src/auth", () => ({
  viewerCan: () => true,
  sessionCan: () => true,
}));

const BASE = "https://identipet.example";
const page = (n: number, pageCount: number, total: number) => ({
  total,
  page: n,
  pageSize: 20,
  pageCount,
});
const dueRow = (i: number) => ({
  petId: `pet-${i}`,
  petName: `Pet ${i}`,
  ownerName: "Owner",
  barangayName: "Carmen",
  standing: "overdue",
  vaccines: [],
});

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.fetchSummary.mockResolvedValue({ kind: "offline", message: "No connection." });
  m.fetchBarangayList.mockResolvedValue({ kind: "offline", message: "No connection." });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

async function show(element: React.ReactElement) {
  await React.act(async () => root.render(element));
}
async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}

describe("Due", () => {
  beforeEach(() => {
    m.fetchDue.mockImplementation(async (_barangay: unknown, _identity: unknown, n: number) => ({
      kind: "ok",
      data: {
        rows: Array.from({ length: n === 3 ? 5 : 20 }, (_, i) => dueRow((n - 1) * 20 + i + 1)),
        overdue: 12,
        dueSoon: 33,
        ...page(n, 3, 45),
      },
    }));
  });

  it("asks the server for the page the pager is on, not the whole list", async () => {
    await show(
      React.createElement(DueScreen, { baseUrl: BASE, role: "administrator", onOpenPet: vi.fn() }),
    );
    expect(m.fetchDue).toHaveBeenLastCalledWith(undefined, expect.anything(), 1);
    expect(box.querySelectorAll("[data-row]")).toHaveLength(20);
    expect(box.textContent).toContain("page 1 of 3, 45 in all");

    await press("Go to 3");
    expect(m.fetchDue).toHaveBeenLastCalledWith(undefined, expect.anything(), 3);
    expect(box.querySelectorAll("[data-row]")).toHaveLength(5);
    expect(box.textContent).toContain("12 overdue");
  });

  it("offers the barangays saved on this phone and never asks the server for the list", async () => {
    await show(
      React.createElement(DueScreen, { baseUrl: BASE, role: "administrator", onOpenPet: vi.fn() }),
    );
    const options = [...box.querySelectorAll("select[aria-label='Barangay'] option")].map(
      (o) => o.textContent,
    );
    expect(options).toEqual(["All barangays", "Carmen", "Macasandig"]);
    expect(m.fetchBarangayList).not.toHaveBeenCalled();
  });

  it("still lists the barangays when the due list itself cannot be reached", async () => {
    m.fetchDue.mockResolvedValue({ kind: "offline", message: "No connection." });
    await show(
      React.createElement(DueScreen, { baseUrl: BASE, role: "administrator", onOpenPet: vi.fn() }),
    );
    expect(box.textContent).toContain("No connection");
    expect(box.querySelectorAll("select[aria-label='Barangay'] option")).toHaveLength(3);
  });

  it("cuts the pages itself when an older server sends the whole list", async () => {
    m.fetchDue.mockResolvedValue({
      kind: "ok",
      data: { rows: Array.from({ length: 45 }, (_, i) => dueRow(i + 1)), overdue: 45, dueSoon: 0 },
    });
    await show(
      React.createElement(DueScreen, { baseUrl: BASE, role: "administrator", onOpenPet: vi.fn() }),
    );
    expect(box.querySelectorAll("[data-row]")).toHaveLength(20);
    expect(box.textContent).toContain("page 1 of 3, 45 in all");
  });
});

describe("Reports", () => {
  it("offers the barangays saved on this phone with no signal", async () => {
    await show(React.createElement(ReportsScreen, { baseUrl: BASE, role: "administrator" }));
    const options = [...box.querySelectorAll("select[aria-label='Barangay'] option")].map(
      (o) => o.textContent,
    );
    expect(options).toEqual(["All barangays", "Carmen", "Macasandig"]);
    expect(m.fetchBarangayList).not.toHaveBeenCalled();
  });
});

describe("Archive", () => {
  const record = (id: string) => ({
    id,
    title: id,
    meta: null,
    archivedAt: "2026-11-01T00:00:00Z",
    archiveReason: null,
  });

  it("asks for one page of each section, and moves one section at a time", async () => {
    m.fetchArchive.mockResolvedValue({
      kind: "ok",
      data: {
        owners: Array.from({ length: 20 }, (_, i) => record(`owner-${i}`)),
        pets: [record("pet-1")],
        tags: [],
        mayRestoreRecords: true,
        mayRestoreTags: true,
        pagination: { owners: page(1, 3, 45), pets: page(1, 1, 1), tags: page(1, 1, 0) },
      },
    });
    await show(
      React.createElement(ArchiveScreen, {
        baseUrl: BASE,
        role: "administrator",
        onOpenPet: vi.fn(),
        onOpenOwner: vi.fn(),
      }),
    );
    expect(m.fetchArchive).toHaveBeenLastCalledWith(expect.anything(), {
      ownersPage: 1,
      petsPage: 1,
      tagsPage: 1,
    });
    expect(box.textContent).toContain("page 1 of 3, 45 in all");

    await press("Go to 2");
    expect(m.fetchArchive).toHaveBeenLastCalledWith(expect.anything(), {
      ownersPage: 2,
      petsPage: 1,
      tagsPage: 1,
    });
  });
});

describe("Audit", () => {
  it("asks for one page of entries and one of scans, with the totals from the server", async () => {
    m.fetchAudit.mockResolvedValue({
      kind: "ok",
      data: {
        events: [],
        scans: [],
        pagination: { events: page(1, 5, 100), scans: page(1, 1, 3) },
      },
    });
    await show(React.createElement(AuditScreen, { baseUrl: BASE, role: "administrator" }));
    expect(m.fetchAudit).toHaveBeenLastCalledWith(expect.anything(), {
      eventsPage: 1,
      scansPage: 1,
    });
    expect(box.textContent).toContain("Audit trail \u00b7 100");

    await press("Go to 4");
    expect(m.fetchAudit).toHaveBeenLastCalledWith(expect.anything(), {
      eventsPage: 4,
      scansPage: 1,
    });
  });
});

describe("Tag Storage", () => {
  const stock = (over: Record<string, unknown> = {}) => ({
    kind: "ok",
    data: {
      rows: [{ id: "t1", label: "CDO-000001", status: "active", issuedAt: null }],
      total: 21,
      page: 1,
      pageCount: 2,
      readyCount: 21,
      local: [],
      savedAt: null,
      offline: false,
      ...over,
    },
  });

  it("asks the server for the page the pager is on", async () => {
    m.stockPage.mockResolvedValue(stock());
    await show(React.createElement(TagStorageScreen, { baseUrl: BASE, role: "administrator" }));
    expect(m.stockPage).toHaveBeenLastCalledWith(expect.anything(), "staff", 1, { force: false });
    expect(box.textContent).toContain("page 1 of 2, 21 in all");

    await press("Go to 2");
    expect(m.stockPage).toHaveBeenLastCalledWith(expect.anything(), "staff", 2, { force: false });
  });

  it("lists a tag numbered on this phone as waiting to sync, before it has synced", async () => {
    m.stockPage.mockResolvedValue(
      stock({
        rows: [],
        total: 0,
        pageCount: 1,
        offline: true,
        savedAt: null,
        local: [
          {
            id: "offline:op-1",
            label: "CDO-000046",
            status: "active",
            issuedAt: null,
            offlineTagId: "op-1",
          },
        ],
      }),
    );
    await show(React.createElement(TagStorageScreen, { baseUrl: BASE, role: "administrator" }));
    const row = box.querySelector("[data-row='CDO-000046']");
    expect(row?.textContent).toContain("waiting to sync");
    expect(box.textContent).toContain("Waiting to sync");
    expect(box.textContent).not.toContain("No blank tags in storage");
  });

  it("says it is showing a saved list, and how old, when offline", async () => {
    m.stockPage.mockResolvedValue(stock({ offline: true, savedAt: Date.now() }));
    await show(React.createElement(TagStorageScreen, { baseUrl: BASE, role: "administrator" }));
    expect(box.textContent).toContain("saved 2 hours ago");
  });
});
