// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UsersScreen } from "../src/screens/UsersScreen";

/**
 * Staff administration asks the server for one page of accounts, like the
 * console's /users page, instead of fetching every account and showing them all.
 */

const m = vi.hoisted(() => ({ fetchUserAdmin: vi.fn() }));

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
  Button: ({ label }: { label: string }) => React.createElement("button", {}, label),
  Card: passChildren,
  CardTitle: passChildren,
  Chip: passChildren,
  EmptyState: ({ title }: { title: string }) => React.createElement("div", {}, title),
  Field: () => null,
  Hint: passChildren,
  PageHeader: passChildren,
  SectionLabel: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("h2", {}, children),
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/components/select", () => ({ Select: () => null }));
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
vi.mock("../src/unsaved", () => ({ UNSAVED_INPUT: "unsaved", useUnsavedChanges: () => {} }));
vi.mock("../src/api", () => ({ fetchUserAdmin: m.fetchUserAdmin, userAction: vi.fn() }));
const token = async () => "test-token";
vi.mock("../src/use-session", () => ({
  useSession: () => ({
    scope: null,
    token,
    session: { profileId: "someone-else", displayName: "Admin" },
  }),
}));
vi.mock("../src/auth", () => ({ viewerCan: () => true, sessionCan: () => true }));

const BASE = "https://identipet.example";
const profile = (i: number) => ({
  id: `staff-${i}`,
  displayName: `Staff member ${String(i).padStart(2, "0")}`,
  role: "field_personnel",
  active: true,
  deactivatedAt: null,
  createdAt: "2026-11-01T00:00:00Z",
});

let root: Root;
let box: HTMLDivElement;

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
  await React.act(async () =>
    root.render(React.createElement(UsersScreen, { baseUrl: BASE, role: "administrator" })),
  );
}
async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}
const staffShown = () =>
  [...box.querySelectorAll("span")].filter((el) => /^Staff member \d+$/.test(el.textContent ?? ""))
    .length;

describe("User management", () => {
  it("asks the server for the page the pager is on, with the server's totals", async () => {
    m.fetchUserAdmin.mockImplementation(async (_identity: unknown, n: number) => ({
      kind: "ok",
      data: {
        profiles: Array.from({ length: n === 3 ? 5 : 20 }, (_, i) => profile((n - 1) * 20 + i + 1)),
        grants: [],
        devices: [],
        total: 45,
        page: n,
        pageSize: 20,
        pageCount: 3,
      },
    }));
    await show();
    expect(m.fetchUserAdmin).toHaveBeenLastCalledWith(expect.anything(), 1);
    expect(staffShown()).toBe(20);
    expect(box.textContent).toContain("Staff · 45");
    expect(box.textContent).toContain("page 1 of 3, 45 in all");

    await press("Go to 3");
    expect(m.fetchUserAdmin).toHaveBeenLastCalledWith(expect.anything(), 3);
    expect(staffShown()).toBe(5);
  });

  it("cuts the pages itself when an older server sends every account", async () => {
    m.fetchUserAdmin.mockResolvedValue({
      kind: "ok",
      data: {
        profiles: Array.from({ length: 45 }, (_, i) => profile(i + 1)),
        grants: [],
        devices: [],
      },
    });
    await show();
    expect(staffShown()).toBe(20);
    expect(box.textContent).toContain("page 1 of 3, 45 in all");
  });
});
