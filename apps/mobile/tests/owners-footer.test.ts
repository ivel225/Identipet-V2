// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnersScreen } from "../src/screens/OwnersScreen";

/**
 * The Owners footer ("Showing 1–20 of 183") counts the search on screen. While
 * a new search or filter is loading, the last search's total is not that
 * number, so the footer says it is loading instead of showing it.
 */

const m = vi.hoisted(() => ({ fetchOwners: vi.fn() }));

const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);
vi.mock("react-native", () => ({ View: passChildren, AppState: {}, Linking: {} }));
vi.mock("../src/components/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => React.createElement("span", {}, children),
}));
vi.mock("../src/components/ui", () => ({
  Badge: passChildren,
  Banner: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement("section", { "data-banner": title }, title, children),
  Button: ({ label, onPress }: { label: string; onPress?: () => void }) =>
    React.createElement("button", { onClick: onPress }, label),
  EmptyState: ({ title }: { title: string }) => React.createElement("div", {}, title),
  Field: () => null,
  List: passChildren,
  ListRow: ({ title }: { title: string }) =>
    React.createElement("div", { "data-row": title }, title),
  MissingInfo: () => null,
  PageHeader: passChildren,
  RegistrationBadge: () => null,
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/components/register-status-hint", () => ({ RegisterStatusHint: () => null }));
vi.mock("../src/components/sync-badge", () => ({
  SavedCopyBadge: () => null,
  SyncBadge: () => null,
}));
vi.mock("../src/components/list-filters", () => ({
  NO_FILTERS: { barangay: "", status: "all" },
  filtersActive: (state: { barangay: string; status: string }) =>
    state.barangay !== "" || state.status !== "all",
  useBarangayOptions: () => [],
  ListFilters: ({
    state,
    onChange,
  }: {
    state: { barangay: string; status: string };
    onChange: (next: { barangay: string; status: string }) => void;
  }) =>
    React.createElement(
      "button",
      { onClick: () => onChange({ ...state, status: "verified" }) },
      "Only verified",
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
      React.createElement("button", { onClick: () => onPage(page + 1) }, "Next page"),
    ),
}));
vi.mock("../src/api", () => ({ fetchOwners: m.fetchOwners }));
vi.mock("../src/use-saved-records", () => ({
  ago: () => "now",
  mentions: () => true,
  useSavedRecords: () => ({ records: [], access: null, newest: null, oldest: null }),
}));
vi.mock("../src/local-records", () => ({
  draftOpenId: (d: { localId: string }) => d.localId,
  ownerDrafts: () => [],
  unshown: <T>(drafts: T[]) => drafts,
  useOutboxSnapshot: () => null,
}));
vi.mock("../src/record-cache", () => ({ projectOwner: vi.fn(), saveCopies: vi.fn() }));
vi.mock("../src/auth", () => ({ viewerCan: () => true }));
const token = async () => "test-token";
vi.mock("../src/use-session", () => ({
  useSession: () => ({
    scope: null,
    token,
    session: { profileId: "staff", displayName: "Test staff" },
  }),
}));

const BASE = "https://identipet.example";
const owner = (i: number) => ({
  id: `owner-${i}`,
  name: `Owner ${i}`,
  address: null,
  hasHouseholdLocation: false,
  registrationStatus: "verified",
  missing: [],
});
const ownersPage = (page: number, pageCount: number, total: number) => ({
  kind: "ok" as const,
  data: {
    rows: Array.from({ length: Math.min(20, total) }, (_, i) => owner((page - 1) * 20 + i + 1)),
    total,
    page,
    pageCount,
  },
});
function later<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

let root: Root;
let box: HTMLDivElement;
let list = 0;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

async function show() {
  // A key per test, so the remembered list view does not carry between tests.
  list += 1;
  await React.act(async () =>
    root.render(
      React.createElement(OwnersScreen, {
        key: list,
        baseUrl: `${BASE}/${list}`,
        role: "administrator",
        onOpen: () => undefined,
      }),
    ),
  );
}
async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}
const footer = () => box.querySelector("[data-footer]")?.textContent ?? null;

describe("Owners footer", () => {
  it("never shows the last search's total while a new filter is loading", async () => {
    m.fetchOwners.mockResolvedValueOnce(ownersPage(1, 10, 183));
    await show();
    expect(footer()).toContain("183 in all");

    const pending = later<ReturnType<typeof ownersPage>>();
    m.fetchOwners.mockReturnValueOnce(pending.promise);
    await press("Only verified");

    expect(m.fetchOwners).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: "verified", page: 1 }),
      expect.anything(),
    );
    expect(box.textContent).not.toContain("183");
    expect(box.textContent).toContain("Counting the matching households…");

    await React.act(async () => pending.resolve(ownersPage(1, 1, 7)));
    expect(footer()).toContain("page 1 of 1, 7 in all");
    expect(box.textContent).not.toContain("Counting the matching households…");
  });

  it("keeps the correct total while the next page of the same search loads", async () => {
    m.fetchOwners.mockResolvedValueOnce(ownersPage(1, 10, 183));
    await show();

    const pending = later<ReturnType<typeof ownersPage>>();
    m.fetchOwners.mockReturnValueOnce(pending.promise);
    await press("Next page");

    expect(m.fetchOwners).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2 }),
      expect.anything(),
    );
    expect(footer()).toContain("183 in all");

    await React.act(async () => pending.resolve(ownersPage(2, 10, 183)));
    expect(footer()).toContain("page 2 of 10, 183 in all");
  });

  it("shows no total from the last search when the new one is refused", async () => {
    m.fetchOwners.mockResolvedValueOnce(ownersPage(1, 10, 183));
    await show();

    m.fetchOwners.mockResolvedValueOnce({ kind: "refused", message: "Refused." });
    await press("Only verified");

    expect(footer()).toBeNull();
    expect(box.textContent).not.toContain("183 in all");
  });
});
