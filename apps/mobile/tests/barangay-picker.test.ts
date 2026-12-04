// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bundledBarangayRows, type DeviceOwnerDetail } from "@identipet/domain";
import { refreshBarangayList } from "../src/barangay-list";
import { EditOwnerForm } from "../src/components/edit-owner";
import { ListFilters, NO_FILTERS, useBarangayOptions } from "../src/components/list-filters";
import { CaptureScreen } from "../src/screens/CaptureScreen";
import { noteAuthorized, scopeFor } from "../src/scope";
import { setCipher } from "../src/vault";
import { testCipher } from "./helpers/offline";

// Keep the real screen and data hooks. Only the native controls are replaced
// with DOM equivalents so the test can inspect the options the screen passes.
const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children,
);
vi.mock("react-native", () => ({ View: passChildren, Pressable: passChildren }));
vi.mock("expo-location", () => ({}));
vi.mock("../src/components/text", () => ({ Text: passChildren }));
vi.mock("../src/components/ui", () => ({
  Banner: passChildren,
  Button: () => null,
  Card: passChildren,
  CardTitle: passChildren,
  Field: () => null,
  Hint: passChildren,
  useStyles: () => ({}),
}));
vi.mock("../src/components/select", () => ({
  Select: ({
    label,
    value,
    options,
  }: {
    label: string;
    value: string;
    options: { id: string; label: string }[];
  }) =>
    React.createElement(
      "select",
      { "aria-label": label, value, onChange: () => undefined },
      options.map((option) =>
        React.createElement("option", { key: option.id, value: option.id }, option.label),
      ),
    ),
}));
vi.mock("../src/outbox", () => ({ CaptureNotSaved: Error, enqueue: vi.fn() }));
vi.mock("../src/screens/PetCaptureScreen", () => ({ PetCaptureScreen: () => null }));
vi.mock("../src/perf", () => ({ saveOutcome: vi.fn(), timeSave: vi.fn() }));
vi.mock("../src/scroll-top", () => ({ useScrollTop: vi.fn() }));
vi.mock("../src/unsaved", () => ({ UNSAVED_INPUT: "", useUnsavedChanges: vi.fn() }));
vi.mock("../src/use-theme", () => ({ useTheme: () => ({ color: {}, radius: {} }) }));

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => storage.get(key) ?? null,
    setItem: async (key: string, value: string) => void storage.set(key, value),
    removeItem: async (key: string) => void storage.delete(key),
  },
}));

const baseUrl = "https://identipet.example";
const scope = scopeFor("officer", baseUrl);
const token = async () => "test-token";
const identity = async () => ({
  baseUrl,
  role: "administrator" as const,
  accessToken: await token(),
});
vi.mock("../src/use-session", () => ({ useSession: () => ({ scope, token }) }));

const request = vi.fn<typeof fetch>();
const noop = () => undefined;
const owner: DeviceOwnerDetail = {
  id: "owner",
  name: "Test Owner",
  firstName: "Test",
  middleName: null,
  lastName: "Owner",
  address: null,
  addressLine: null,
  registrationStatus: "verified",
  hasHouseholdLocation: false,
  missing: [],
  contactNumber: null,
  email: null,
  barangayId: "b1000000-0000-4000-8000-000000000099",
  barangayName: "Former barangay",
  version: 1,
  archivedAt: null,
  archiveReason: null,
  pets: [],
};

function Filters() {
  return React.createElement(ListFilters, {
    state: NO_FILTERS,
    barangays: useBarangayOptions(identity),
    onChange: noop,
  });
}

const pickers = [
  {
    name: "Capture",
    element: () =>
      React.createElement(CaptureScreen, {
        baseUrl,
        role: "administrator",
        onCaptured: noop,
        onDone: noop,
        onOpenOwner: noop,
      }),
  },
  {
    name: "Edit owner",
    element: () =>
      React.createElement(EditOwnerForm, {
        record: owner,
        identity,
        onSaved: noop,
        onCancel: noop,
      }),
  },
  { name: "Owners/Pets filters", element: () => React.createElement(Filters) },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  storage.clear();
  request.mockReset();
  request.mockRejectedValue(new TypeError("Network request failed"));
  vi.stubGlobal("fetch", request);
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setCipher(testCipher());
  await noteAuthorized(scope);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  container.remove();
  setCipher(null);
  vi.unstubAllGlobals();
});

async function mount(element: React.ReactElement) {
  await React.act(async () => root.render(element));
  const select = container.querySelector<HTMLSelectElement>('select[aria-label="Barangay"]');
  if (!select) throw new Error("The screen did not render a barangay picker.");
  return select;
}

it.each(pickers)(
  "$name offers all 80 barangays when the network request rejects",
  async ({ element }) => {
    const select = await mount(element());

    const options = new Map(Array.from(select.options, (option) => [option.value, option.text]));
    for (const { id, name } of bundledBarangayRows()) expect(options.get(id)).toBe(name);
    expect(request).toHaveBeenCalledWith(`${baseUrl}/api/barangays`, expect.anything());
    expect(container.textContent).not.toContain("The barangay list needs a connection");
  },
);

it("Capture shows the bundled barangays before a slow refresh finishes", async () => {
  const pending = Promise.withResolvers<Response>();
  request.mockReturnValueOnce(pending.promise);

  try {
    const select = await mount(pickers[0]!.element());
    expect(request).toHaveBeenCalledWith(`${baseUrl}/api/barangays`, expect.anything());
    expect(Array.from(select.options).slice(1)).toHaveLength(80);
  } finally {
    await React.act(async () => pending.resolve(Response.error()));
  }
});

it.each(pickers)(
  "$name keeps the encrypted server copy when refresh fails",
  async ({ element }) => {
    const cachedRow = { id: bundledBarangayRows()[0]!.id, name: "Updated barangay name" };
    request.mockResolvedValueOnce(Response.json({ rows: [cachedRow] }));
    await refreshBarangayList(scope, identity);

    const select = await mount(element());
    const options = Array.from(select.options, (option) => option.text);
    expect(options).toContain(cachedRow.name);
    expect(options).not.toContain(bundledBarangayRows()[0]!.name);
    expect(options).not.toContain(bundledBarangayRows()[1]!.name);
  },
);
it("Edit owner prefers the saved server list and keeps its selected barangay when omitted", async () => {
  const cachedRow = { id: bundledBarangayRows()[0]!.id, name: "Updated barangay name" };
  request.mockResolvedValueOnce(Response.json({ rows: [cachedRow] }));
  await refreshBarangayList(scope, identity);

  const select = await mount(
    React.createElement(EditOwnerForm, {
      record: owner,
      identity,
      onSaved: noop,
      onCancel: noop,
    }),
  );

  expect(Array.from(select.options, (option) => option.text)).toEqual([
    "No barangay",
    cachedRow.name,
    owner.barangayName,
  ]);
  expect(select.value).toBe(owner.barangayId);
});
