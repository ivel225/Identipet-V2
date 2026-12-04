// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SUGGESTION_DELAY_MS,
  SUGGESTION_LIMIT,
  type DeviceOwnerSummary,
  type DeviceTaggablePet,
} from "@identipet/domain";
import { forgetListViews } from "../src/list-source";
import { projectOwner, projectPet, saveCopies, type CachedOwner } from "../src/record-cache";
import { applySnapshot, type OfflineRegister } from "../src/offline-register";
import { resetRegisterMemoForTests } from "../src/register-store";
import { currentGeneration, noteAuthorized } from "../src/scope";
import { setCipher } from "../src/vault";
import { tagLinks } from "../src/tag-links";
import type { QueueItem } from "../src/outbox";
import { testCipher } from "./helpers/offline";

const state = vi.hoisted(() => ({
  searchPets: vi.fn(),
  linkTagToPet: vi.fn(),
  fetchOwners: vi.fn(),
  useMockSaved: true,
  saved: {
    access: { allowed: true as const, expiresAt: Date.now() + 86_400_000 },
    records: [] as CachedOwner[],
    oldest: null as number | null,
    newest: null as number | null,
  },
  outboxItems: [] as QueueItem[],
}));

const children = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => "00000000-0000-4000-8000-000000000001",
}));

vi.mock("react-native", () => ({
  View: children,
  Clipboard: { setString: vi.fn() },
}));
vi.mock("../src/components/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => React.createElement("span", {}, children),
}));
vi.mock("../src/components/ui", () => ({
  Banner: ({ title, children: content }: { title: string; children?: React.ReactNode }) =>
    React.createElement("section", {}, title, content),
  Button: ({
    label,
    onPress,
    disabled,
    busy,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    busy?: boolean;
  }) => React.createElement("button", { onClick: onPress, disabled: disabled || busy }, label),
  Card: children,
  CardTitle: children,
  Hint: ({ children }: { children?: React.ReactNode }) => React.createElement("p", {}, children),
  Chip: ({ label, onPress }: { label: string; onPress: () => void }) =>
    React.createElement("button", { onClick: onPress }, label),
  EmptyState: ({ title, children: content }: { title: string; children?: React.ReactNode }) =>
    React.createElement("div", {}, title, content),
  List: ({ title, children: content }: { title?: string; children?: React.ReactNode }) =>
    React.createElement(
      "div",
      { "data-list-title": title ?? "" },
      title ? React.createElement("h4", {}, title) : null,
      content,
    ),
  ListRow: ({ title, meta, onPress }: { title: string; meta?: string; onPress?: () => void }) =>
    React.createElement(
      "div",
      { "data-testid": "list-row", onClick: onPress },
      title,
      meta ? ` — ${meta}` : null,
    ),
  Field: ({
    label,
    value,
    onChangeText,
    placeholder,
  }: {
    label: string;
    value: string;
    onChangeText: (text: string) => void;
    placeholder?: string;
  }) =>
    React.createElement("input", {
      "aria-label": label,
      placeholder,
      value,
      onInput: (event: React.FormEvent<HTMLInputElement>) =>
        onChangeText(event.currentTarget.value),
      onChange: () => undefined,
    }),
  useStyles: () => ({ bodyText: {}, hint: {} }),
}));
vi.mock("../src/components/page-footer", () => ({
  PageFooter: ({
    page,
    pageCount,
    total,
    shown,
    onPage,
  }: {
    page: number;
    pageCount: number;
    total: number;
    shown: number;
    onPage: (page: number) => void;
  }) =>
    React.createElement(
      "footer",
      {
        "data-testid": "pager",
        "data-page": String(page),
        "data-page-count": String(pageCount),
        "data-total": String(total),
        "data-shown": String(shown),
      },
      `Showing ${shown} of ${total} (page ${page}/${pageCount})`,
      React.createElement("button", { onClick: () => onPage(page + 1) }, "Next"),
    ),
}));
vi.mock("../src/screens/PetCaptureScreen", () => ({ PetCaptureScreen: () => null }));
vi.mock("../src/api", () => ({
  actOnTag: vi.fn(),
  confirmWrittenTag: vi.fn(),
  issueStockTag: vi.fn(),
  renameTagId: vi.fn(),
  resolveTag: vi.fn(),
  searchPets: state.searchPets,
  linkTagToPet: state.linkTagToPet,
  fetchOwners: state.fetchOwners,
}));
vi.mock("../src/nfc", () => ({
  checkNfc: async () => "ready",
  writeTagPayload: vi.fn(),
}));
vi.mock("../src/offline-tags", () => ({
  discardOfflineTag: vi.fn(),
  holdOfflineTagWrite: () => () => undefined,
  knownTagLabels: async () => [],
  markOfflineTagConfirmed: vi.fn(),
  markOfflineTagNotWritten: vi.fn(),
  markOfflineTagWriting: vi.fn(),
  markOfflineTagWritten: vi.fn(),
  nextProposedLabel: () => "CDO-000001",
  prepareOfflineTag: vi.fn(),
  registerTagLabels: async () => [],
}));
vi.mock("../src/tag-links", async () => {
  return await vi.importActual<typeof import("../src/tag-links")>("../src/tag-links");
});
vi.mock("../src/stock-cache", () => ({
  rememberSeenStockLabels: vi.fn(),
  refreshStockQuietly: async () => undefined,
  // Tag storage as saved on this phone: the stock tag StockTagLink queues by ID.
  savedStock: async () => ({
    savedAt: Date.now(),
    rows: [{ id: "tag-stock-17", label: "CDO-000017", status: "active", issuedAt: null }],
  }),
  seenStockLabels: async () => [],
}));
vi.mock("../src/offline-register", async () => {
  return await vi.importActual<typeof import("../src/offline-register")>("../src/offline-register");
});
vi.mock("../src/scan-digest", () => ({ tokenDigest: vi.fn() }));
vi.mock("../src/unsaved", () => ({ useUnsavedChanges: vi.fn() }));
const stableScope = vi.hoisted(() => ({
  profileId: "staff",
  deployment: "https://identipet.example",
}));
const stableToken = vi.hoisted(() => async () => "test-token");

vi.mock("../src/use-session", () => ({
  useSession: () => ({
    token: stableToken,
    scope: stableScope,
    session: null,
  }),
}));
vi.mock("../src/use-saved-records", async () => {
  const actual = await vi.importActual<typeof import("../src/use-saved-records")>(
    "../src/use-saved-records",
  );
  return {
    ...actual,
    useSavedRecords: (kind: "owner" | "pet", active: boolean) => {
      const real = actual.useSavedRecords(kind, !state.useMockSaved && active);
      if (!state.useMockSaved) return real;
      return active ? state.saved : { access: null, records: [], oldest: null, newest: null };
    },
  };
});
vi.mock("../src/local-records", async () => {
  const actual =
    await vi.importActual<typeof import("../src/local-records")>("../src/local-records");
  return {
    ...actual,
    useOutboxSnapshot: () => ({ items: state.outboxItems }),
  };
});

const { TagAssign } = await import("../src/components/tag-assign");
const { StockTagLink } = await import("../src/components/stock-tag-link");
const { PetForHouseholdScreen } = await import("../src/screens/PetForHouseholdScreen");
const { useDebounced } = await import("../src/use-register");

const BASE_URL = "https://identipet.example";

let root: Root;
let box: HTMLDivElement;

function makePets(count: number, prefix = "Pet"): DeviceTaggablePet[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `pet-${i + 1}`,
    name: `${prefix} ${i + 1}`,
    species: "dog",
    ownerName: `Owner ${i + 1}`,
    hasLiveTag: false,
  }));
}

function makeOwners(count: number, prefix = "Owner"): DeviceOwnerSummary[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `owner-${i + 1}`,
    name: `${prefix} ${i + 1}`,
    address: `Address ${i + 1}`,
    registrationStatus: "verified",
    hasHouseholdLocation: false,
    missing: [],
  }));
}

function makeCachedOwners(count: number, prefix = "Saved Owner"): CachedOwner[] {
  const baseTime = Date.now();
  return Array.from({ length: count }, (_, i) => ({
    kind: "owner",
    id: `saved-owner-${i + 1}`,
    displayName: `${prefix} ${i + 1}`,
    firstName: prefix,
    middleName: null,
    lastName: String(i + 1),
    version: 1,
    barangayId: null,
    barangayName: "Carmen",
    registrationStatus: "verified",
    petIds: [],
    cachedAt: baseTime - i * 1000,
    origin: "recent",
    packBarangayId: null,
  }));
}

function makeOwnerDraft(localId: string, firstName: string, lastName: string): QueueItem {
  return {
    version: 2,
    operation: {
      clientOperationId: localId,
      entity: "owner_draft",
      capturedAt: Date.now(),
      payload: {
        firstName,
        middleName: "",
        lastName,
        contactNumber: "",
        email: "",
        addressLine: "Purok 1",
        barangayId: "",
      },
    },
    queuedAt: new Date().toISOString(),
    localSavedAt: new Date().toISOString(),
    state: "pending",
    attempts: 0,
    attemptLog: [],
    nextAttemptAt: 0,
    needsAttention: false,
  };
}

async function flushMicrotasks(rounds = 4) {
  for (let i = 0; i < rounds; i += 1) {
    await Promise.resolve();
  }
}

async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing button "${label}" in: ${box.textContent}`);
  await React.act(async () => {
    button.click();
    await flushMicrotasks();
  });
}

async function typeInto(label: string, text: string) {
  const input = box.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!input) throw new Error(`Missing input "${label}" in: ${box.innerHTML}`);
  await React.act(async () => {
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await flushMicrotasks();
  });
}

beforeEach(async () => {
  storage.clear();
  forgetListViews();
  resetRegisterMemoForTests();
  setCipher(testCipher());
  await noteAuthorized(stableScope);
  state.searchPets.mockReset();
  state.linkTagToPet.mockReset();
  state.fetchOwners.mockReset();
  state.useMockSaved = true;
  state.saved = {
    access: { allowed: true, expiresAt: Date.now() + 86_400_000 },
    records: [],
    oldest: null,
    newest: null,
  };
  state.outboxItems = [];
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  vi.useRealTimers();
  await React.act(async () => root.unmount());
  box.remove();
  setCipher(null);
  vi.unstubAllGlobals();
});

describe("suggest 10, filter as you type pickers (phone)", () => {
  it("TagAssign pet picker loads 10 most recent pets on open without a Search button and caps results at 10", async () => {
    state.searchPets.mockResolvedValue({ kind: "results", pets: makePets(12) });

    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          baseUrl: BASE_URL,
          role: "administrator",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });

    expect(state.searchPets).not.toHaveBeenCalled();

    await press("More options");

    const searchBtn = [...box.querySelectorAll("button")].find(
      (el) => el.textContent === "Search pets",
    );
    expect(searchBtn).toBeUndefined();
    expect(state.searchPets).toHaveBeenCalledTimes(1);
    expect(state.searchPets.mock.calls[0]?.[0] ?? "").toBe("");

    const petButtons = [...box.querySelectorAll("button")].filter((el) =>
      el.textContent?.startsWith("Use for "),
    );
    expect(petButtons).toHaveLength(SUGGESTION_LIMIT);
    expect(box.textContent).not.toContain("Use for Pet 11");
  });

  it("TagAssign pet picker auto-searches 1-char input after 300 ms debounce and latest request wins", async () => {
    vi.useFakeTimers();
    state.searchPets.mockResolvedValueOnce({ kind: "results", pets: makePets(2) });

    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          baseUrl: BASE_URL,
          role: "administrator",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });

    await press("More options");
    expect(state.searchPets).toHaveBeenCalledTimes(1);

    const first = Promise.withResolvers<{ kind: "results"; pets: DeviceTaggablePet[] }>();
    const second = Promise.withResolvers<{ kind: "results"; pets: DeviceTaggablePet[] }>();
    state.searchPets.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await typeInto("Assign to a pet", "j");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS - 50);
    });
    expect(state.searchPets).toHaveBeenCalledTimes(1);

    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
    });
    expect(state.searchPets).toHaveBeenCalledTimes(2);
    expect(state.searchPets).toHaveBeenLastCalledWith("j", expect.anything());

    await typeInto("Assign to a pet", "ju");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    expect(state.searchPets).toHaveBeenCalledTimes(3);
    expect(state.searchPets).toHaveBeenLastCalledWith("ju", expect.anything());

    await React.act(async () => {
      second.resolve({
        kind: "results",
        pets: [
          { id: "p-ju", name: "Juniper", species: "dog", ownerName: "Ana", hasLiveTag: false },
        ],
      });
      await flushMicrotasks();
    });
    await React.act(async () => {
      first.resolve({
        kind: "results",
        pets: [{ id: "p-j", name: "Juno", species: "dog", ownerName: "Ben", hasLiveTag: false }],
      });
      await flushMicrotasks();
    });

    expect(box.textContent).toContain("Use for Juniper");
    expect(box.textContent).not.toContain("Use for Juno");
  });

  it("TagAssign pet picker keeps clear offline message without crashing and blocks Field Personnel", async () => {
    vi.useFakeTimers();
    state.searchPets
      .mockResolvedValueOnce({ kind: "offline", message: "Could not reach the server." })
      .mockRejectedValueOnce(new Error("Network request failed"));

    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          baseUrl: BASE_URL,
          role: "administrator",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });

    await press("More options");
    expect(box.textContent).toContain("Could not reach the server.");

    await typeInto("Assign to a pet", "a");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    expect(box.textContent).toContain("Could not reach the server.");

    state.searchPets.mockClear();
    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          baseUrl: BASE_URL,
          role: "field_personnel",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });
    expect(box.querySelector("button")).toBeNull();
    expect(box.querySelector("input")).toBeNull();
    expect(state.searchPets).not.toHaveBeenCalled();
  });

  it("StockTagLink loads 10 most recent pets on open without a Search button, debounces 1-char typing with latest-wins, caps at 10, and handles offline", async () => {
    vi.useFakeTimers();
    state.searchPets.mockResolvedValueOnce({ kind: "results", pets: makePets(12) });

    await React.act(async () => {
      root.render(
        React.createElement(StockTagLink, {
          label: "CDO-000017",
          baseUrl: BASE_URL,
          role: "veterinary_staff",
        }),
      );
      await flushMicrotasks();
    });

    const searchBtn = [...box.querySelectorAll("button")].find((el) => el.textContent === "Search");
    expect(searchBtn).toBeUndefined();
    expect(state.searchPets).toHaveBeenCalledTimes(1);
    expect(state.searchPets.mock.calls[0]?.[0] ?? "").toBe("");
    expect(box.querySelectorAll('[data-testid="list-row"]')).toHaveLength(SUGGESTION_LIMIT);

    const first = Promise.withResolvers<{ kind: "results"; pets: DeviceTaggablePet[] }>();
    const second = Promise.withResolvers<{ kind: "results"; pets: DeviceTaggablePet[] }>();
    state.searchPets.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    await typeInto("Link to an animal", "b");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS - 50);
    });
    expect(state.searchPets).toHaveBeenCalledTimes(1);

    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
    });
    expect(state.searchPets).toHaveBeenCalledTimes(2);
    expect(state.searchPets).toHaveBeenLastCalledWith("b", expect.anything());

    await typeInto("Link to an animal", "ba");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    expect(state.searchPets).toHaveBeenCalledTimes(3);
    expect(state.searchPets).toHaveBeenLastCalledWith("ba", expect.anything());

    await React.act(async () => {
      second.resolve({
        kind: "results",
        pets: [{ id: "p-ba", name: "Bantay", species: "dog", ownerName: "Ana", hasLiveTag: false }],
      });
      await flushMicrotasks();
    });
    await React.act(async () => {
      first.resolve({
        kind: "results",
        pets: [{ id: "p-b", name: "Bruno", species: "dog", ownerName: "Ben", hasLiveTag: false }],
      });
      await flushMicrotasks();
    });

    expect(box.textContent).toContain("Bantay");
    expect(box.textContent).not.toContain("Bruno");

    state.searchPets.mockResolvedValueOnce({
      kind: "offline",
      message: "Could not reach the server.",
    });
    await typeInto("Link to an animal", "c");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    expect(box.textContent).toContain("Could not reach the server.");

    state.searchPets.mockRejectedValueOnce(new Error("Network request failed"));
    await typeInto("Link to an animal", "d");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    expect(box.textContent).toContain("Could not reach the server.");

    state.searchPets.mockClear();
    await React.act(async () => {
      root.render(
        React.createElement(StockTagLink, {
          label: "CDO-000017",
          baseUrl: BASE_URL,
          role: "field_personnel",
        }),
      );
      await flushMicrotasks();
    });
    expect(box.textContent).toBe("");
    expect(state.searchPets).not.toHaveBeenCalled();
  });

  it("PetForHouseholdScreen empty search shows 10 most recent households (suggest=1) plus waiting offline drafts without a pager", async () => {
    state.outboxItems = [makeOwnerDraft("draft-1", "Draft", "Household")];
    state.fetchOwners.mockResolvedValue({
      kind: "ok",
      data: { rows: makeOwners(12), total: 50, page: 1, pageCount: 5 },
    });

    await React.act(async () => {
      root.render(
        React.createElement(PetForHouseholdScreen, {
          baseUrl: BASE_URL,
          role: "veterinary_staff",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });

    expect(state.fetchOwners).toHaveBeenCalledWith({ suggest: "1" }, expect.anything());
    expect(box.textContent).toContain("Draft Household");
    expect(box.textContent).toContain("Owner 1");
    expect(box.textContent).toContain("Owner 10");
    expect(box.textContent).not.toContain("Owner 11");
    expect(box.querySelector('[data-testid="pager"]')).toBeNull();
  });

  it("PetForHouseholdScreen typing runs debounced paged server search with numbered pages", async () => {
    vi.useFakeTimers();
    state.fetchOwners
      .mockResolvedValueOnce({
        kind: "ok",
        data: { rows: makeOwners(10), total: 50, page: 1, pageCount: 5 },
      })
      .mockResolvedValueOnce({
        kind: "ok",
        data: {
          rows: [
            {
              id: "owner-j",
              name: "Juan Cruz",
              address: "Carmen",
              registrationStatus: "verified",
              hasHouseholdLocation: false,
              missing: [],
            },
          ],
          total: 25,
          page: 1,
          pageCount: 2,
        },
      });

    await React.act(async () => {
      root.render(
        React.createElement(PetForHouseholdScreen, {
          baseUrl: BASE_URL,
          role: "veterinary_staff",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });

    expect(box.querySelector('[data-testid="pager"]')).toBeNull();

    await typeInto("Find the household", "j");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS - 50);
      await flushMicrotasks();
    });
    expect(state.fetchOwners).toHaveBeenCalledTimes(1);

    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(50);
      await flushMicrotasks();
    });

    expect(state.fetchOwners).toHaveBeenCalledTimes(2);
    expect(state.fetchOwners).toHaveBeenLastCalledWith({ q: "j", page: 1 }, expect.anything());
    expect(box.textContent).toContain("Juan Cruz");
    expect(box.querySelector('[data-testid="pager"]')).not.toBeNull();
  });

  it("PetForHouseholdScreen offline with an empty box shows 10 most recent saved households without a pager, and pages matches when typing", async () => {
    vi.useFakeTimers();
    state.fetchOwners.mockResolvedValue({
      kind: "offline",
      message: "Could not reach the server.",
    });
    state.saved = {
      access: { allowed: true, expiresAt: Date.now() + 86_400_000 },
      records: makeCachedOwners(15),
      oldest: Date.now() - 15_000,
      newest: Date.now(),
    };
    state.outboxItems = [makeOwnerDraft("draft-1", "Draft", "Owner")];

    await React.act(async () => {
      root.render(
        React.createElement(PetForHouseholdScreen, {
          baseUrl: BASE_URL,
          role: "veterinary_staff",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });

    expect(box.textContent).toContain("Draft Owner");
    expect(box.textContent).toContain("Saved Owner 1");
    expect(box.textContent).toContain("Saved Owner 10");
    expect(box.textContent).not.toContain("Saved Owner 11");
    expect(box.querySelector('[data-testid="pager"]')).toBeNull();

    await typeInto("Find the household", "Owner");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });

    const pager = box.querySelector('[data-testid="pager"]');
    expect(pager).not.toBeNull();
    expect(pager?.getAttribute("data-total")).toBe("16");
  });

  it("uses shared SUGGESTION_DELAY_MS (250 ms) across TagPetPicker, StockTagLink, and PetForHouseholdScreen while keeping useDebounced default at 300 ms", async () => {
    expect(SUGGESTION_DELAY_MS).toBe(250);
    vi.useFakeTimers();

    function DebounceProbe({ value }: { value: string }) {
      const settled = useDebounced(value);
      return React.createElement("span", { "data-testid": "debounced-default" }, settled);
    }

    await React.act(async () => {
      root.render(React.createElement(DebounceProbe, { value: "a" }));
    });
    await React.act(async () => {
      root.render(React.createElement(DebounceProbe, { value: "ab" }));
    });
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
    });
    expect(box.querySelector('[data-testid="debounced-default"]')?.textContent).toBe("a");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(box.querySelector('[data-testid="debounced-default"]')?.textContent).toBe("ab");

    state.searchPets.mockResolvedValue({ kind: "results", pets: makePets(2) });
    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          baseUrl: BASE_URL,
          role: "administrator",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });
    await press("More options");
    state.searchPets.mockClear();
    await typeInto("Assign to a pet", "x");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS - 1);
      await flushMicrotasks();
    });
    expect(state.searchPets).not.toHaveBeenCalled();
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
    });
    expect(state.searchPets).toHaveBeenCalledWith("x", expect.anything());

    state.searchPets.mockClear();
    await React.act(async () => {
      root.render(
        React.createElement(StockTagLink, {
          label: "CDO-000017",
          baseUrl: BASE_URL,
          role: "veterinary_staff",
        }),
      );
      await flushMicrotasks();
    });
    state.searchPets.mockClear();
    await typeInto("Link to an animal", "y");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS - 1);
      await flushMicrotasks();
    });
    expect(state.searchPets).not.toHaveBeenCalled();
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
    });
    expect(state.searchPets).toHaveBeenCalledWith("y", expect.anything());

    state.fetchOwners.mockResolvedValue({
      kind: "ok",
      data: { rows: makeOwners(2), total: 2, page: 1, pageCount: 1 },
    });
    await React.act(async () => {
      root.render(
        React.createElement(PetForHouseholdScreen, {
          baseUrl: BASE_URL,
          role: "veterinary_staff",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });
    state.fetchOwners.mockClear();
    await typeInto("Find the household", "z");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS - 1);
      await flushMicrotasks();
    });
    expect(state.fetchOwners).not.toHaveBeenCalled();
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
    });
    expect(state.fetchOwners).toHaveBeenCalledWith({ q: "z", page: 1 }, expect.anything());
  });

  it("orders offline saved households by registration date (createdAt), falls back to save time, and tie-breaks by id", async () => {
    state.useMockSaved = false;
    state.fetchOwners.mockResolvedValue({
      kind: "offline",
      message: "Could not reach the server.",
    });
    state.outboxItems = [makeOwnerDraft("draft-1", "Draft", "Household")];

    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const guard = { generation: currentGeneration() };
    const entries: CachedOwner[] = [
      projectOwner(
        {
          id: "owner-new-reg",
          name: "Owner NewReg",
          address: null,
          registrationStatus: "verified",
          hasHouseholdLocation: false,
          missing: [],
          createdAt: new Date(now - 60_000).toISOString(),
        } as never,
        now - 2 * DAY,
        "recent",
      ),
      projectOwner(
        {
          id: "owner-b",
          name: "Owner TieB",
          address: null,
          registrationStatus: "verified",
          hasHouseholdLocation: false,
          missing: [],
          createdAt: new Date(now - 3_600_000).toISOString(),
        } as never,
        now - 60_000,
        "recent",
      ),
      projectOwner(
        {
          id: "owner-a",
          name: "Owner TieA",
          address: null,
          registrationStatus: "verified",
          hasHouseholdLocation: false,
          missing: [],
          createdAt: new Date(now - 3_600_000).toISOString(),
        } as never,
        now - 120_000,
        "recent",
      ),
      ...Array.from({ length: 6 }, (_, i) =>
        projectOwner(
          {
            id: `owner-fb-${i + 1}`,
            name: `Owner Fallback ${i + 1}`,
            address: null,
            registrationStatus: "verified",
            hasHouseholdLocation: false,
            missing: [],
          },
          now - DAY - (i + 1) * 1000,
          "recent",
        ),
      ),
      projectOwner(
        {
          id: "owner-fb-z",
          name: "Owner TieFallbackZ",
          address: null,
          registrationStatus: "verified",
          hasHouseholdLocation: false,
          missing: [],
        },
        now - DAY - 10_000,
        "recent",
      ),
      projectOwner(
        {
          id: "owner-fb-a",
          name: "Owner TieFallbackA",
          address: null,
          registrationStatus: "verified",
          hasHouseholdLocation: false,
          missing: [],
        },
        now - DAY - 10_000,
        "recent",
      ),
    ];
    await saveCopies(stableScope, entries, guard);

    await React.act(async () => {
      root.render(
        React.createElement(PetForHouseholdScreen, {
          baseUrl: BASE_URL,
          role: "veterinary_staff",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks(8);
    });

    const rows = [...box.querySelectorAll('[data-testid="list-row"]')].map(
      (el) => el.textContent ?? "",
    );
    expect(rows).toHaveLength(1 + SUGGESTION_LIMIT);
    expect(rows[0]).toContain("Draft Household");
    expect(rows[1]).toContain("Owner NewReg");
    expect(rows[2]).toContain("Owner TieA");
    expect(rows[3]).toContain("Owner TieB");
    expect(rows[10]).toContain("Owner TieFallbackA");
    expect(box.textContent).not.toContain("Owner TieFallbackZ");
    expect(box.querySelector('[data-testid="pager"]')).toBeNull();
  });

  it("TagAssign pet picker offline shows 10 most recent saved pets with saved-records note, filters locally by name and owner, and keeps locally tagged pets unpickable", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const snapshot: OfflineRegister = {
      generatedAt: new Date(now).toISOString(),
      complete: true,
      owners: [
        {
          id: "o-maria",
          name: "Maria Santos",
          firstName: "Maria",
          middleName: null,
          lastName: "Santos",
          barangayId: null,
          barangayName: "Carmen",
          registrationStatus: "verified",
          version: 1,
        },
        {
          id: "o-other",
          name: "Pedro Reyes",
          firstName: "Pedro",
          middleName: null,
          lastName: "Reyes",
          barangayId: null,
          barangayName: "Lapasan",
          registrationStatus: "verified",
          version: 1,
        },
      ],
      pets: Array.from({ length: 12 }, (_, i) => ({
        id: `pet-off-${String(i + 1).padStart(2, "0")}`,
        ownerId: i === 2 ? "o-maria" : "o-other",
        ownerName: i === 2 ? "Maria Santos" : "Pedro Reyes",
        name: i === 1 ? "Tagged Buddy" : `Saved Pet ${i + 1}`,
        species: "dog" as const,
        sex: "male" as const,
        breed: "Aspin",
        color: "brown",
        markings: null,
        age: "2 years",
        registrationStatus: "verified" as const,
        version: 1,
        vaccination: "current" as const,
      })),
      tags: [
        {
          tokenDigest: "a".repeat(64),
          label: "CDO-000099",
          status: "active",
          petId: "pet-off-02",
          inStorage: false,
        },
      ],
      barangays: [],
    };
    await applySnapshot(stableScope, snapshot, currentGeneration(), now - DAY);
    await saveCopies(
      stableScope,
      [
        projectPet(
          {
            id: "pet-off-03",
            ownerId: "o-maria",
            name: "Saved Pet 3",
            species: "dog",
            breed: "Aspin",
            color: "brown",
            markings: null,
            age: "2 years",
            ownerName: "Maria Santos",
            registrationStatus: "verified",
            vaccination: "current",
            missing: [],
            createdAt: new Date(now - 10_000).toISOString(),
          } as never,
          now - 2 * DAY,
          "recent",
        ),
      ],
      { generation: currentGeneration() },
    );

    state.searchPets.mockResolvedValue({
      kind: "offline",
      message: "Could not reach the server.",
    });

    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          baseUrl: BASE_URL,
          role: "administrator",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });
    await press("More options");
    await React.act(async () => {
      await flushMicrotasks(8);
    });

    expect(box.textContent).toContain("saved records on this phone");
    expect(box.textContent).toContain("Tagged Buddy already has a live tag.");
    const taggedBtn = [...box.querySelectorAll("button")].find(
      (el) => el.textContent === "Use for Tagged Buddy",
    );
    expect(taggedBtn).toBeUndefined();
    const useButtons = [...box.querySelectorAll("button")].filter((el) =>
      el.textContent?.startsWith("Use for "),
    );
    expect(useButtons.length).toBeLessThanOrEqual(SUGGESTION_LIMIT);
    expect(useButtons[0]?.textContent).toBe("Use for Saved Pet 3");

    await typeInto("Assign to a pet", "mArIa");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    const filteredButtons = [...box.querySelectorAll("button")].filter((el) =>
      el.textContent?.startsWith("Use for "),
    );
    expect(filteredButtons.map((b) => b.textContent)).toEqual(["Use for Saved Pet 3"]);

    await press("Use for Saved Pet 3");
    expect(box.textContent).toContain("Write tag for Saved Pet 3");

    state.searchPets.mockResolvedValueOnce({
      kind: "results",
      pets: [
        { id: "pet-on", name: "Online Rex", species: "dog", ownerName: "Ana", hasLiveTag: false },
      ],
    });
    await React.act(async () => {
      root.render(
        React.createElement(TagAssign, {
          key: "online-again",
          baseUrl: BASE_URL,
          role: "administrator",
          onDone: () => undefined,
        }),
      );
      await flushMicrotasks();
    });
    await press("More options");
    expect(box.textContent).toContain("Use for Online Rex");
    expect(box.textContent).not.toContain("saved records on this phone");
  });

  it("StockTagLink offline shows 10 most recent saved pets with saved-records note, filters locally, keeps locally tagged pets unpickable, and queues link in tag-links", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const DAY = 24 * 60 * 60 * 1000;
    const snapshot: OfflineRegister = {
      generatedAt: new Date(now).toISOString(),
      complete: true,
      owners: [
        {
          id: "o-juan",
          name: "Juan Dela Cruz",
          firstName: "Juan",
          middleName: null,
          lastName: "Dela Cruz",
          barangayId: null,
          barangayName: "Carmen",
          registrationStatus: "verified",
          version: 1,
        },
        {
          id: "o-pedro",
          name: "Pedro Reyes",
          firstName: "Pedro",
          middleName: null,
          lastName: "Reyes",
          barangayId: null,
          barangayName: "Lapasan",
          registrationStatus: "verified",
          version: 1,
        },
      ],
      pets: Array.from({ length: 12 }, (_, i) => ({
        id: `pet-stock-${String(i + 1).padStart(2, "0")}`,
        ownerId: i === 4 ? "o-juan" : "o-pedro",
        ownerName: i === 4 ? "Juan Dela Cruz" : "Pedro Reyes",
        name: i === 1 ? "Tagged Spot" : `Stock Pet ${i + 1}`,
        species: "dog" as const,
        sex: "male" as const,
        breed: "Aspin",
        color: "black",
        markings: null,
        age: "1 year",
        registrationStatus: "verified" as const,
        version: 1,
        vaccination: "current" as const,
      })),
      tags: [
        {
          tokenDigest: "b".repeat(64),
          label: "CDO-000088",
          status: "active",
          petId: "pet-stock-02",
          inStorage: false,
        },
      ],
      barangays: [],
    };
    await applySnapshot(stableScope, snapshot, currentGeneration(), now - DAY);

    state.searchPets.mockResolvedValue({
      kind: "offline",
      message: "Could not reach the server.",
    });
    state.linkTagToPet.mockResolvedValue({
      kind: "offline",
      message: "Could not reach the server.",
    });

    await React.act(async () => {
      root.render(
        React.createElement(StockTagLink, {
          label: "CDO-000017",
          baseUrl: BASE_URL,
          role: "veterinary_staff",
        }),
      );
      await flushMicrotasks(8);
    });

    expect(box.textContent).toContain("saved records on this phone");
    const initialRows = [...box.querySelectorAll('[data-testid="list-row"]')];
    expect(initialRows).toHaveLength(SUGGESTION_LIMIT);

    const taggedRow = initialRows.find((el) => el.textContent?.includes("Tagged Spot"));
    expect(taggedRow?.textContent).toContain("already has a tag");
    if (taggedRow) {
      await React.act(async () => {
        (taggedRow as HTMLElement).click();
        await flushMicrotasks();
      });
    }
    expect(await tagLinks()).toEqual([]);

    await typeInto("Link to an animal", "jUaN");
    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);
      await flushMicrotasks();
    });
    const filteredRows = [...box.querySelectorAll('[data-testid="list-row"]')];
    expect(filteredRows).toHaveLength(1);
    expect(filteredRows[0]?.textContent).toContain("Stock Pet 5");

    await React.act(async () => {
      (filteredRows[0] as HTMLElement).click();
      await flushMicrotasks(8);
    });

    const queued = await tagLinks();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({
      petId: "pet-stock-05",
      petName: "Stock Pet 5",
      label: "CDO-000017",
      tagId: "tag-stock-17",
      status: "pending",
    });
    expect(box.textContent).toContain("Saved on this phone");
  });
});
