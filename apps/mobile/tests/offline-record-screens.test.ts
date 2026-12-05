// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  bundledBarangayRows,
  type Capability,
  type DeviceOwnerDetail,
  type DevicePetDetail,
  type DeviceSession,
  type UserRole,
} from "@identipet/domain";
import { OWNER_PAYLOAD, petPayload, testCipher, uuid } from "./helpers/offline";

const m = vi.hoisted(() => ({
  alert: vi.fn(),
  tagAssign: null as {
    onBusyChange?: (busy: boolean) => void;
    onOfflineConfirmed?: () => void;
  } | null,
  role: "veterinary_staff" as UserRole,
  capabilities: [
    "manage_tags",
    "manage_vaccinations",
    "register_records",
    "edit_verified_records",
    "view_exact_location",
    "view_aggregate_map",
  ] as Capability[],
}));

const storage = new Map<string, string>();
vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (k: string) => storage.get(k) ?? null,
    setItem: async (k: string, v: string) => void storage.set(k, v),
    removeItem: async (k: string) => void storage.delete(k),
  },
}));

let uuidCounter = 0;
vi.mock("expo-crypto", () => ({
  randomUUID: () => uuid(++uuidCounter),
  getRandomBytes: (n: number) => new Uint8Array(n).fill(7),
}));
vi.mock("expo-location", () => ({
  requestForegroundPermissionsAsync: vi.fn(async () => ({ granted: true })),
  getCurrentPositionAsync: vi.fn(async () => ({
    coords: { longitude: 124.645, latitude: 8.477, accuracy: 8 },
  })),
  LocationAccuracy: { High: 4 },
}));
vi.mock("expo-file-system", () => ({
  Directory: class {},
  File: class {
    exists = false;
    delete() {}
  },
  Paths: { cache: "file://cache", info: () => ({ exists: true, isDirectory: true }) },
}));
vi.mock("expo-image-picker", () => ({}));
vi.mock("expo-image-manipulator", () => ({ ImageManipulator: {}, SaveFormat: { JPEG: "jpeg" } }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));
vi.mock("expo-network", () => ({}));

const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);

vi.mock("react-native", () => ({
  View: passChildren,
  Pressable: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    accessibilityState,
  }: {
    children?: React.ReactNode | ((state: { pressed: boolean }) => React.ReactNode);
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    accessibilityState?: { disabled?: boolean };
  }) =>
    React.createElement(
      "button",
      {
        onClick: disabled ? undefined : onPress,
        disabled: Boolean(disabled || accessibilityState?.disabled),
        "aria-label": accessibilityLabel,
      },
      typeof children === "function" ? children({ pressed: false }) : children,
    ),
  Image: ({
    source,
    accessibilityLabel,
  }: {
    source?: { uri?: string };
    accessibilityLabel?: string;
  }) => React.createElement("img", { src: source?.uri ?? "", alt: accessibilityLabel ?? "" }),
  Alert: { alert: m.alert },
  Linking: { openURL: vi.fn() },
  StyleSheet: {
    create: <T extends Record<string, unknown>>(s: T) => s,
    flatten: (s: unknown) => s ?? {},
    hairlineWidth: 1,
  },
}));

vi.mock("../src/components/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => React.createElement("span", {}, children),
  TextInput: ({
    value,
    onChangeText,
    editable,
    accessibilityLabel,
    placeholder,
  }: {
    value?: string;
    onChangeText?: (v: string) => void;
    editable?: boolean;
    accessibilityLabel?: string;
    placeholder?: string;
  }) =>
    React.createElement("input", {
      "aria-label": accessibilityLabel,
      value: value ?? "",
      placeholder,
      disabled: editable === false,
      readOnly: editable === false,
      onInput: (e: React.FormEvent<HTMLInputElement>) => onChangeText?.(e.currentTarget.value),
      onChange: () => undefined,
    }),
}));

vi.mock("../src/components/ui", () => ({
  Banner: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement(
      "section",
      { "data-banner": title },
      React.createElement("strong", {}, title),
      children,
    ),
  Button: ({
    label,
    onPress,
    disabled,
    busy,
    accessibilityLabel,
  }: {
    label: string;
    onPress: () => void;
    disabled?: boolean;
    busy?: boolean;
    accessibilityLabel?: string;
  }) =>
    React.createElement(
      "button",
      {
        type: "button",
        "aria-label": accessibilityLabel ?? label,
        onClick: onPress,
        disabled: Boolean(disabled || busy),
      },
      label,
    ),
  Card: ({ children }: { children?: React.ReactNode }) => React.createElement("div", {}, children),
  CardTitle: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("h3", {}, children),
  Chip: ({ label, active, onPress }: { label: string; active: boolean; onPress: () => void }) =>
    React.createElement(
      "button",
      { type: "button", "aria-pressed": active, onClick: onPress },
      label,
    ),
  EmptyState: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement("div", {}, title, children),
  Field: ({
    label,
    value,
    onChangeText,
    hint,
    error,
  }: {
    label: string;
    value: string;
    onChangeText: (v: string) => void;
    hint?: string;
    error?: string;
  }) =>
    React.createElement(
      "label",
      {},
      label,
      React.createElement("input", {
        "aria-label": label,
        value,
        onInput: (e: React.FormEvent<HTMLInputElement>) => onChangeText(e.currentTarget.value),
        onChange: () => undefined,
      }),
      hint ? React.createElement("span", {}, hint) : null,
      error ? React.createElement("span", {}, error) : null,
    ),
  Hint: ({ children }: { children?: React.ReactNode }) => React.createElement("p", {}, children),
  List: ({ title, children }: { title?: string; children?: React.ReactNode }) =>
    React.createElement("div", {}, title ? React.createElement("h4", {}, title) : null, children),
  ListRow: ({
    title,
    meta,
    badges,
    onPress,
  }: {
    title: string;
    meta?: string | null;
    badges?: React.ReactNode;
    onPress?: () => void;
  }) =>
    onPress
      ? React.createElement(
          "button",
          { type: "button", onClick: onPress },
          title,
          " ",
          badges,
          " ",
          meta ?? "",
        )
      : React.createElement("div", {}, title, " ", badges, " ", meta ?? ""),
  MissingInfo: () => null,
  PageHeader: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement("header", {}, React.createElement("h1", {}, title), children),
  Badge: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("span", { "data-badge": "true" }, children),
  RegistrationBadge: ({ status }: { status: string }) => React.createElement("span", {}, status),
  SectionLabel: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("h4", {}, children),
  VaccinationBadge: ({ standing }: { standing: string }) =>
    React.createElement("span", {}, standing),
  useStyles: () => ({
    bodyText: {},
    label: {},
    fieldHint: {},
    field: {},
    input: {},
    sectionLabel: {},
    listRowTitle: {},
    error: {},
  }),
}));

vi.mock("../src/components/select", () => ({
  Select: ({
    label,
    value,
    options,
    onChange,
  }: {
    label: string;
    value: string;
    options: { id: string; label: string }[];
    onChange: (next: string) => void;
  }) =>
    React.createElement(
      "select",
      {
        "aria-label": label,
        value,
        onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value),
      },
      options.map((o) => React.createElement("option", { key: o.id, value: o.id }, o.label)),
    ),
}));

vi.mock("../src/components/page-footer", () => ({
  PageFooter: ({ total, note }: { total: number; note?: string | null }) =>
    React.createElement("div", {}, `Total ${total}`, note ? ` ${note}` : ""),
  Paged: <T>({
    rows,
    children,
  }: {
    rows: readonly T[];
    children: (slice: readonly T[]) => React.ReactNode;
  }) => React.createElement("div", {}, children(rows)),
}));

vi.mock("../src/components/icons", () => ({ BrandMark: () => null, Icon: () => null }));
vi.mock("../src/components/sparkline", () => ({ Sparkline: () => null }));
vi.mock("../src/components/tag-assign", () => ({
  TagAssign: (props: {
    onBusyChange?: (busy: boolean) => void;
    onOfflineConfirmed?: () => void;
  }) => {
    m.tagAssign = props;
    return React.createElement("div", { "data-testid": "tag-assign" });
  },
}));
vi.mock("../src/components/pet-photo", () => ({ PetPhoto: () => null }));
vi.mock("../src/components/offline-tag-link", () => ({
  OfflineTagLink: () => React.createElement("div", { "data-testid": "offline-tag-link" }),
}));
vi.mock("../src/components/archive-card", () => ({ ArchiveCard: () => null }));
vi.mock("../src/components/vaccination-form", () => ({ VaccinationForm: () => null }));
vi.mock("../src/components/vaccination-detail", () => ({ VaccinationDetail: () => null }));
vi.mock("../src/components/tag-actions", () => ({
  ReplacementWriter: () => null,
  TagActions: () => null,
}));
vi.mock("../src/components/edit-owner", () => ({ EditOwnerForm: () => null }));
vi.mock("../src/components/edit-pet", () => ({ EditPetForm: () => null }));
vi.mock("../src/scroll-top", () => ({ useScrollTop: () => () => undefined }));
vi.mock("../src/unsaved", () => ({ UNSAVED_INPUT: "Unsaved", useUnsavedChanges: vi.fn() }));
vi.mock("../src/perf", () => ({
  afterPaint: (fn: () => void) => fn(),
  beginAttempt: () => null,
  complete: vi.fn(),
  handOver: vi.fn(),
  peekHandedOver: () => null,
  recordTiming: () => undefined,
  saveOutcome: vi.fn(),
  takeOver: () => null,
  timeSave: async (fn: (t: unknown) => Promise<unknown>) => fn(undefined),
}));
vi.mock("../src/use-theme", () => ({
  useTheme: () => ({
    scheme: "light",
    color: {
      text: "#000",
      textMuted: "#666",
      textSubtle: "#888",
      border: "#ddd",
      borderStrong: "#bbb",
      surface: "#fff",
      surfaceRaised: "#fff",
      surfaceSunken: "#eee",
      primary: "#06f",
      primaryFg: "#fff",
      primarySoft: "#eef",
      primaryHover: "#05d",
      success: "#080",
      successSoft: "#efe",
      warning: "#a60",
      warningSoft: "#ffe",
      danger: "#c00",
      dangerSoft: "#fee",
      info: "#06c",
      infoSoft: "#eef",
    },
    radius: { md: 6, xl: 12 },
    space: (n: number) => n * 4,
    label: { fontSize: 11, fontWeight: "600", letterSpacing: 0.5, textTransform: "uppercase" },
    touchTarget: 44,
  }),
}));

const BASE_URL = "https://identipet.example";
const SCOPE = { profileId: "staff-1", deployment: BASE_URL };
const token = async () => "test-token";

vi.mock("../src/use-session", () => ({
  useSession: () => ({
    scope: SCOPE,
    token,
    session: {
      accessToken: "test-token",
      refreshToken: "refresh-token",
      expiresAt: Date.now() + 60_000,
      profileId: "staff-1",
      displayName: "Dr. Lito Santos",
      role: m.role,
      capabilities: m.capabilities,
    } satisfies DeviceSession,
  }),
}));

let box: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  storage.clear();
  uuidCounter = 0;
  m.alert.mockReset();
  m.role = "veterinary_staff";
  m.capabilities = [
    "manage_tags",
    "manage_vaccinations",
    "register_records",
    "edit_verified_records",
    "view_exact_location",
    "view_aggregate_map",
  ];
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Network request failed");
    }),
  );

  const vault = await import("../src/vault");
  vault.setCipher(testCipher());
  const scopeMod = await import("../src/scope");
  scopeMod.setActiveScope(SCOPE);
  await scopeMod.noteAuthorized(SCOPE);
  const queueOwner = await import("../src/queue-owner");
  queueOwner.setQueueOwner({
    profileId: "staff-1",
    baseUrl: BASE_URL,
    displayName: "Dr. Lito Santos",
  });
  const listSource = await import("../src/list-source");
  listSource.forgetListViews();

  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

async function clickButton(textMatch: string | RegExp) {
  const buttons = [...box.querySelectorAll("button")];
  const target = buttons.find((b) =>
    typeof textMatch === "string"
      ? b.textContent?.trim() === textMatch || b.textContent?.includes(textMatch)
      : textMatch.test(b.textContent ?? ""),
  );
  if (!target) {
    throw new Error(
      `Missing button matching ${String(textMatch)}. Found: ${buttons.map((b) => b.textContent).join(" | ")}`,
    );
  }
  await React.act(async () => target.click());
}

async function setInput(label: string, value: string) {
  const input = box.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (!input) throw new Error(`Missing input ${label}`);
  await React.act(async () => {
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function setSelect(label: string, value: string) {
  const select = box.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`);
  if (!select) throw new Error(`Missing select ${label}`);
  await React.act(async () => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

describe("collar tag choices on a pet waiting to sync", () => {
  async function showPet(petLocalId: string) {
    const ob = await import("../src/outbox");
    const lr = await import("../src/local-records");
    const { PetRecordScreen } = await import("../src/screens/RecordScreens");
    const snap = await ob.snapshot(SCOPE);
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: snap },
          React.createElement(PetRecordScreen, {
            id: petLocalId,
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });
  }
  const shown = (id: string) => box.querySelector(`[data-testid="${id}"]`) !== null;

  it("offers both ways to add a tag until one is waiting, then neither", async () => {
    const ob = await import("../src/outbox");
    const tl = await import("../src/tag-links");
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      payload: { ...petPayload("Bantay"), ownerId: uuid(900) },
    });

    await showPet(petLocalId);
    expect(shown("tag-assign")).toBe(true);
    expect(shown("offline-tag-link")).toBe(true);

    await tl.enqueueTagLink({ petClientOperationId: petLocalId, label: "CDO-000099" });
    await showPet(petLocalId);
    expect(box.textContent).toContain("CDO-000099");
    expect(shown("tag-assign")).toBe(false);
    expect(shown("offline-tag-link")).toBe(false);
    expect(box.textContent).toContain("already has a tag waiting to link");
  });

  it("keeps the writer open through a write that queues its own link", async () => {
    const ob = await import("../src/outbox");
    const tl = await import("../src/tag-links");
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      payload: { ...petPayload("Muning"), ownerId: uuid(901) },
    });

    await showPet(petLocalId);
    // The write starts, and queues its link before the chip is written.
    await React.act(async () => m.tagAssign?.onBusyChange?.(true));
    await tl.enqueueTagLink({
      petClientOperationId: petLocalId,
      label: "CDO-000100",
      offlineTagId: "numbering-1",
    });
    await showPet(petLocalId);

    expect(shown("tag-assign")).toBe(true);
    expect(shown("offline-tag-link")).toBe(false);
  });

  it("closes the writer once the write is over, so a second tag cannot be queued", async () => {
    const ob = await import("../src/outbox");
    const tl = await import("../src/tag-links");
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      payload: { ...petPayload("Tagpi"), ownerId: uuid(902) },
    });

    await showPet(petLocalId);
    await React.act(async () => m.tagAssign?.onBusyChange?.(true));
    await tl.enqueueTagLink({
      petClientOperationId: petLocalId,
      label: "CDO-000101",
      offlineTagId: "numbering-2",
    });
    // The chip is written and confirmed; the writer then reports the write over.
    await React.act(async () => m.tagAssign?.onOfflineConfirmed?.());
    expect(shown("tag-assign")).toBe(true); // still writing
    await React.act(async () => m.tagAssign?.onBusyChange?.(false));
    await settle();

    expect(shown("tag-assign")).toBe(false);
    expect(shown("offline-tag-link")).toBe(false);
    expect(box.textContent).toContain("already has a tag waiting to link");
    expect(box.textContent).toContain("Tag verified");
    expect(box.textContent).toContain("This tag will link to Tagpi");
  });

  it("offers both again after a write that ended without queuing a link", async () => {
    const ob = await import("../src/outbox");
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      payload: { ...petPayload("Puti"), ownerId: uuid(903) },
    });

    await showPet(petLocalId);
    await React.act(async () => m.tagAssign?.onBusyChange?.(true));
    expect(shown("offline-tag-link")).toBe(false);
    // Cancelled, or the tag was left alone: its link was released.
    await React.act(async () => m.tagAssign?.onBusyChange?.(false));
    await settle();

    expect(shown("tag-assign")).toBe(true);
    expect(shown("offline-tag-link")).toBe(true);
    expect(box.textContent).not.toContain("already has a tag waiting to link");
  });

  it("offers both again once the waiting link was refused", async () => {
    const ob = await import("../src/outbox");
    const tl = await import("../src/tag-links");
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      payload: { ...petPayload("Itim"), ownerId: uuid(904) },
    });
    await tl.enqueueTagLink({ petClientOperationId: petLocalId, label: "CDO-000102" });
    await refuseLinks(() => "server-pet-904");

    await showPet(petLocalId);
    expect(box.textContent).toContain("Tag taken.");
    expect(shown("tag-assign")).toBe(true);
    expect(shown("offline-tag-link")).toBe(true);
    expect(box.textContent).not.toContain("already has a tag waiting to link");
  });
});

/** Let queued reads and the re-renders they cause finish. */
async function settle() {
  for (let i = 0; i < 10; i++) {
    await React.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

/** Send the waiting links to an office that refuses them (409), then go offline again. */
async function refuseLinks(resolvePetId: (op: string) => string | undefined) {
  const tl = await import("../src/tag-links");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ message: "Tag taken." }, { status: 409 })),
  );
  await tl.drainTagLinks({
    baseUrl: BASE_URL,
    role: "veterinary_staff",
    profileId: "staff-1",
    resolvePetId,
  });
  expect((await tl.tagLinks()).map((l) => l.status)).toEqual(["failed"]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("Network request failed");
    }),
  );
}

describe("collar tag choices on a registered pet opened offline", () => {
  const PET_ID = uuid(850);
  const cachedPet: DevicePetDetail = {
    id: PET_ID,
    name: "Bantay",
    species: "dog",
    sex: "male",
    breed: "Aspin",
    color: "Black",
    markings: null,
    age: "3 years",
    birthDate: null,
    ownerId: uuid(851),
    ownerName: "Pedro Reyes",
    registrationStatus: "verified",
    vaccination: "none",
    missing: [],
    version: 3,
    archivedAt: null,
    archiveReason: null,
    photoId: null,
    vaccinations: [],
    tags: [],
  };

  async function showSavedCopy() {
    const cache = await import("../src/record-cache");
    const scopeMod = await import("../src/scope");
    await cache.rememberRecord(SCOPE, "pet", cachedPet, {
      generation: scopeMod.currentGeneration(),
    });
    const ob = await import("../src/outbox");
    const lr = await import("../src/local-records");
    const { PetRecordScreen } = await import("../src/screens/RecordScreens");
    const snap = await ob.snapshot(SCOPE);
    await React.act(async () => root.render(null));
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: snap },
          React.createElement(PetRecordScreen, {
            id: PET_ID,
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });
    await settle();
    expect(box.textContent).toContain("Bantay");
  }
  const shown = (id: string) => box.querySelector(`[data-testid="${id}"]`) !== null;

  it("hides Write new NFC tag and the link card once a tag is waiting to link", async () => {
    const tl = await import("../src/tag-links");
    await showSavedCopy();
    expect(shown("tag-assign")).toBe(true);
    expect(shown("offline-tag-link")).toBe(true);

    await tl.enqueueTagLink({ petId: PET_ID, petName: "Bantay", label: "CDO-090104", tagId: "t" });
    await showSavedCopy();
    expect(box.textContent).toContain("CDO-090104");
    expect(box.textContent).toContain("Saved on this phone — links when back online");
    expect(shown("tag-assign")).toBe(false);
    expect(shown("offline-tag-link")).toBe(false);
    expect(box.textContent).toContain(
      "This animal already has a tag waiting to link. To use a different tag, discard this one in the Queue first.",
    );
  });

  it("keeps a running write open until it is over, then closes it", async () => {
    const tl = await import("../src/tag-links");
    await showSavedCopy();
    await React.act(async () => m.tagAssign?.onBusyChange?.(true));
    await tl.enqueueTagLink({ petId: PET_ID, label: "CDO-090206", offlineTagId: "numbering-3" });
    await React.act(async () => m.tagAssign?.onOfflineConfirmed?.());
    await settle();
    expect(box.textContent).toContain("CDO-090206"); // its link is listed…
    expect(shown("tag-assign")).toBe(true); // …and the writer stays while it writes

    await React.act(async () => m.tagAssign?.onBusyChange?.(false));
    await settle();
    expect(shown("tag-assign")).toBe(false);
    expect(shown("offline-tag-link")).toBe(false);
    expect(box.textContent).toContain("already has a tag waiting to link");
    expect(box.textContent).toContain("Tag verified");
  });

  it("offers both again once the waiting link was refused", async () => {
    const tl = await import("../src/tag-links");
    await tl.enqueueTagLink({ petId: PET_ID, label: "CDO-090105" });
    await refuseLinks(() => undefined);

    await showSavedCopy();
    expect(box.textContent).toContain("Tag taken.");
    expect(shown("tag-assign")).toBe(true);
    expect(shown("offline-tag-link")).toBe(true);
    expect(box.textContent).not.toContain("already has a tag waiting to link");
  });
});

describe("the Queue's Sync now button", () => {
  it("asks for a sync that skips retry waits", async () => {
    const ob = await import("../src/outbox");
    const lr = await import("../src/local-records");
    const { QueueScreen } = await import("../src/screens/QueueScreen");
    const snap = await ob.snapshot(SCOPE);
    const syncNow = vi.fn(async () => snap);
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: snap },
          React.createElement(QueueScreen, {
            role: "veterinary_staff",
            onOpenOwner: vi.fn(),
            onOpenPet: vi.fn(),
            outbox: {
              status: "online",
              online: true,
              syncing: false,
              snapshot: snap,
              photosWaiting: 0,
              totals: { locations: 0, photos: 0, tagLinks: 0, offlineTags: 0 },
              runs: [],
              lastSuccessAt: null,
              register: null,
              revision: 0,
              scope: SCOPE,
              syncNow,
              refresh: async () => snap,
            },
          }),
        ),
      );
    });
    await clickButton("Sync now");
    expect(syncNow).toHaveBeenCalledTimes(1);
    expect(syncNow).toHaveBeenCalledWith({ retryNow: true });
  });
});

describe("offline draft open and edit screens (Track A items 1 & 2)", () => {
  it("opens waiting owner and pet drafts by localId from Owners, Pets, Search, and Queue, and marks edited items in Queue", async () => {
    const ob = await import("../src/outbox");
    const lr = await import("../src/local-records");
    const { OutboxSnapshotProvider } = lr;
    const { OwnersScreen } = await import("../src/screens/OwnersScreen");
    const { PetsScreen } = await import("../src/screens/PetsScreen");
    const { SearchScreen } = await import("../src/screens/SearchScreen");
    const { QueueScreen } = await import("../src/screens/QueueScreen");

    const barangays = bundledBarangayRows();
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: {
        ...OWNER_PAYLOAD,
        firstName: "Rosa",
        lastName: "Mendoza",
        barangayId: barangays[0]!.id,
      },
    });
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: { ...petPayload("Tagpi"), breed: "Aspin" },
    });
    await ob.editCapture(
      ownerLocalId,
      {
        entity: "owner_draft",
        payload: {
          ...OWNER_PAYLOAD,
          firstName: "Rosita",
          lastName: "Mendoza",
          barangayId: barangays[1]!.id,
        },
      },
      { scope: SCOPE, role: "veterinary_staff" },
    );

    const snap = await ob.snapshot(SCOPE);

    const openOwnerFromOwners = vi.fn();
    await React.act(async () => {
      root.render(
        React.createElement(
          OutboxSnapshotProvider,
          { value: snap },
          React.createElement(OwnersScreen, {
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpen: openOwnerFromOwners,
          }),
        ),
      );
    });
    await clickButton(/Rosita Mendoza/);
    expect(openOwnerFromOwners).toHaveBeenCalledWith(ownerLocalId);

    const openPetFromPets = vi.fn();
    await React.act(async () => {
      root.render(
        React.createElement(
          OutboxSnapshotProvider,
          { value: snap },
          React.createElement(PetsScreen, {
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpen: openPetFromPets,
          }),
        ),
      );
    });
    await clickButton(/Tagpi/);
    expect(openPetFromPets).toHaveBeenCalledWith(petLocalId);

    const openOwnerFromSearch = vi.fn();
    const openPetFromSearch = vi.fn();
    await React.act(async () => {
      root.render(
        React.createElement(
          OutboxSnapshotProvider,
          { value: snap },
          React.createElement(SearchScreen, {
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenOwner: openOwnerFromSearch,
            onOpenPet: openPetFromSearch,
          }),
        ),
      );
    });
    await setInput("Search the register", "Rosita");
    await React.act(async () => {
      await new Promise((r) => setTimeout(r, 350));
    });
    await clickButton(/Rosita Mendoza/);
    expect(openOwnerFromSearch).toHaveBeenCalledWith(ownerLocalId);

    const openOwnerFromQueue = vi.fn();
    const openPetFromQueue = vi.fn();
    await React.act(async () => {
      root.render(
        React.createElement(
          OutboxSnapshotProvider,
          { value: snap },
          React.createElement(QueueScreen, {
            role: "veterinary_staff",
            onOpenOwner: openOwnerFromQueue,
            onOpenPet: openPetFromQueue,
            outbox: {
              status: "offline",
              online: false,
              syncing: false,
              snapshot: snap,
              photosWaiting: 0,
              totals: { locations: 0, photos: 0, tagLinks: 0, offlineTags: 0 },
              runs: [],
              lastSuccessAt: null,
              register: null,
              revision: 0,
              scope: SCOPE,
              syncNow: async () => snap,
              refresh: async () => snap,
            },
          }),
        ),
      );
    });
    expect(box.textContent).toContain("Edited, waiting to sync");
    await clickButton(/Rosita Mendoza/);
    expect(openOwnerFromQueue).toHaveBeenCalledWith(ownerLocalId);
    await clickButton(/Tagpi/);
    expect(openPetFromQueue).toHaveBeenCalledWith(petLocalId);
  });

  it("renders offline owner and pet draft details with all fields, bidirectional links, Edit form, and seamless sync transition without blank state", async () => {
    const ob = await import("../src/outbox");
    const lr = await import("../src/local-records");
    const ph = await import("../src/photos");
    const tl = await import("../src/tag-links");
    const { OwnerRecordScreen, PetRecordScreen } = await import("../src/screens/RecordScreens");

    const barangays = bundledBarangayRows();
    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: {
        firstName: "Carlos",
        middleName: "D.",
        lastName: "Garcia",
        contactNumber: "+63 917 888 9999",
        email: "carlos@example.com",
        addressLine: "12 Rizal St",
        barangayId: barangays[0]!.id,
      },
    });
    await ob.enqueue({
      entity: "household_location",
      ownerClientOperationId: ownerLocalId,
      payload: {
        longitude: 124.6412,
        latitude: 8.4777,
        accuracyM: 9,
        source: "device_gps",
        consentGiven: true,
      },
    });
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: {
        name: "Muning",
        species: "cat",
        sex: "female",
        breed: "Siamese",
        color: "Cream",
        birthDate: "2023-05-10",
        distinguishingMarks: "Blue eyes",
      },
    });
    await ph.enqueuePhoto({
      petClientOperationId: petLocalId,
      fileUri: "file://cache/muning.jpg",
      byteLength: 2048,
    });
    await tl.enqueueTagLink({
      petClientOperationId: petLocalId,
      label: "CDO-000099",
    });

    const snap = await ob.snapshot(SCOPE);
    const onOpenPet = vi.fn();
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: snap },
          React.createElement(OwnerRecordScreen, {
            id: ownerLocalId,
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenPet,
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });

    expect(box.textContent).toContain("Saved on this phone, waiting to sync");
    expect(box.textContent).toContain("+63 917 888 9999");
    expect(box.textContent).toContain("carlos@example.com");
    expect(box.textContent).toContain("12 Rizal St");
    expect(box.textContent).toContain(barangays[0]!.name);
    expect(box.textContent).toContain("8.47770");
    await clickButton(/Muning/);
    expect(onOpenPet).toHaveBeenCalledWith(petLocalId);

    // Edit the waiting owner in place from the offline detail screen.
    await clickButton("Edit");
    await setInput("First name", "Carlo");
    await setSelect("Barangay", barangays[2]!.id);
    await clickButton("Save changes");

    const updatedSnap = await ob.snapshot(SCOPE);
    expect(lr.findOwnerDraft(updatedSnap.items, ownerLocalId)?.firstName).toBe("Carlo");
    expect(lr.findOwnerDraft(updatedSnap.items, ownerLocalId)?.barangayId).toBe(barangays[2]!.id);

    // Mount PetRecordScreen for the child pet draft.
    const onOpenOwner = vi.fn();
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: updatedSnap },
          React.createElement(PetRecordScreen, {
            id: petLocalId,
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenOwner,
          }),
        ),
      );
    });
    expect(box.textContent).toContain("Saved on this phone, waiting to sync");
    expect(box.textContent).toContain("Siamese");
    expect(box.textContent).toContain("Blue eyes");
    expect(box.textContent).toContain("CDO-000099");
    expect(box.textContent).toContain("Vaccinations");
    expect(box.querySelector("img")).not.toBeNull();
    await clickButton(/Carlo D\. Garcia/);
    expect(onOpenOwner).toHaveBeenCalledWith(ownerLocalId);

    // Seamless transition when sync finishes while OwnerRecordScreen is open: no blank loading screen.
    const pendingServerFetch = Promise.withResolvers<Response>();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => pendingServerFetch.promise),
    );
    const syncedSnap: typeof updatedSnap = {
      ...updatedSnap,
      items: updatedSnap.items.map((item) =>
        item.operation.clientOperationId === ownerLocalId
          ? { ...item, state: "synced", entityId: "server-owner-1" }
          : item,
      ),
    };
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: syncedSnap },
          React.createElement(OwnerRecordScreen, {
            id: ownerLocalId,
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenPet,
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });
    expect(box.textContent).not.toContain("Loading the record");
    expect(box.textContent).toContain("Carlo D. Garcia");

    const serverDetail: DeviceOwnerDetail = {
      id: "server-owner-1",
      name: "Carlo D. Garcia",
      firstName: "Carlo",
      middleName: "D.",
      lastName: "Garcia",
      contactNumber: "+63 917 888 9999",
      email: "carlos@example.com",
      address: "12 Rizal St",
      addressLine: "12 Rizal St",
      barangayId: barangays[2]!.id,
      barangayName: barangays[2]!.name,
      registrationStatus: "verified",
      hasHouseholdLocation: true,
      missing: [],
      version: 1,
      archivedAt: null,
      archiveReason: null,
      pets: [],
    };
    await React.act(async () => {
      pendingServerFetch.resolve(Response.json(serverDetail));
    });
    expect(box.textContent).toContain("Carlo D. Garcia");
    expect(box.textContent).not.toContain("Saved on this phone, waiting to sync");

    // Refused sync keeps entered data and shows why.
    const refusedSnap: typeof updatedSnap = {
      ...updatedSnap,
      items: updatedSnap.items.map((item) =>
        item.operation.clientOperationId === ownerLocalId
          ? {
              ...item,
              state: "failed",
              needsAttention: true,
              reason: "invalid_payload",
              lastError: "Invalid barangay selection",
            }
          : item,
      ),
    };
    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: refusedSnap },
          React.createElement(OwnerRecordScreen, {
            id: ownerLocalId,
            baseUrl: BASE_URL,
            role: "veterinary_staff",
            onOpenPet,
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });
    expect(box.textContent).toContain("Invalid barangay selection");
    expect(box.textContent).toContain("Carlo D. Garcia");
  });

  it("edits barangay on cached server owners offline, keeps last-saved values across multiple edits, and disables unheld fields with a one-line reason", async () => {
    const ob = await import("../src/outbox");
    const { OfflineRecordChange } = await import("../src/components/offline-record-change");
    const barangays = bundledBarangayRows();

    const cachedOwner: DeviceOwnerDetail = {
      id: uuid(801),
      name: "Pedro Reyes",
      firstName: "Pedro",
      middleName: null,
      lastName: "Reyes",
      contactNumber: null,
      email: null,
      address: null,
      addressLine: null,
      barangayId: barangays[0]!.id,
      barangayName: barangays[0]!.name,
      registrationStatus: "verified",
      hasHouseholdLocation: false,
      missing: [],
      version: 2,
      archivedAt: null,
      archiveReason: null,
      pets: [],
    };

    const identity = async () => ({
      baseUrl: BASE_URL,
      role: "veterinary_staff" as const,
      accessToken: "test-token",
    });

    await React.act(async () => {
      root.render(
        React.createElement(OfflineRecordChange, {
          kind: "owner",
          record: cachedOwner,
          role: "veterinary_staff",
          identity,
        }),
      );
    });

    await clickButton("Edit this household offline");
    expect(
      box.querySelector<HTMLInputElement>('input[aria-label="Contact number"]')?.disabled,
    ).toBe(true);
    expect(box.querySelector<HTMLInputElement>('input[aria-label="Email"]')?.disabled).toBe(true);
    expect(
      box.querySelector<HTMLInputElement>('input[aria-label="Street address"]')?.disabled,
    ).toBe(true);
    expect(box.textContent).toContain("not stored on this phone");

    await setInput("First name", "Pablo");
    await clickButton("Save on this phone");

    await clickButton("Edit this household offline");
    expect(box.querySelector<HTMLInputElement>('input[aria-label="First name"]')?.value).toBe(
      "Pablo",
    );
    await setSelect("Barangay", barangays[3]!.id);
    await clickButton("Save on this phone");

    const snap = await ob.snapshot(SCOPE);
    const updates = snap.items.filter((i) => i.operation.entity === "owner_update");
    expect(updates).toHaveLength(2);
    expect(updates.map((u) => (u.operation as { baseVersion?: number }).baseVersion)).toEqual([
      2, 3,
    ]);
    expect(updates[1]?.operation.payload).toMatchObject({ barangayId: barangays[3]!.id });

    const cachedPet: DevicePetDetail = {
      id: uuid(802),
      name: "Bantay",
      species: "dog",
      sex: "male",
      breed: "Aspin",
      color: "Black",
      markings: null,
      age: "Unknown",
      birthDate: null,
      ownerId: cachedOwner.id,
      ownerName: "Pedro Reyes",
      registrationStatus: "verified",
      vaccination: "none",
      missing: [],
      version: 3,
      archivedAt: null,
      archiveReason: null,
      photoId: null,
      vaccinations: [],
      tags: [],
    };
    await React.act(async () => {
      root.render(
        React.createElement(OfflineRecordChange, {
          kind: "pet",
          record: cachedPet,
          role: "veterinary_staff",
          identity,
        }),
      );
    });
    await clickButton("Edit this animal offline");
    expect(box.querySelector<HTMLInputElement>('input[aria-label="Birth date"]')?.disabled).toBe(
      true,
    );
    expect(box.querySelector<HTMLInputElement>('input[aria-label="Household"]')?.disabled).toBe(
      true,
    );
    expect(box.querySelector<HTMLInputElement>('input[aria-label="Photograph"]')?.disabled).toBe(
      true,
    );
  });

  it("keeps Field Personnel strictly read-only on offline draft details, Queue, and cached server records", async () => {
    m.role = "field_personnel";
    m.capabilities = ["view_exact_location"];

    const ob = await import("../src/outbox");
    const lr = await import("../src/local-records");
    const { OwnerRecordScreen, PetRecordScreen } = await import("../src/screens/RecordScreens");
    const { OfflineRecordChange } = await import("../src/components/offline-record-change");

    const ownerLocalId = await ob.enqueue({
      entity: "owner_draft",
      payload: { ...OWNER_PAYLOAD },
    });
    const petLocalId = await ob.enqueue({
      entity: "pet_draft",
      ownerClientOperationId: ownerLocalId,
      payload: { ...petPayload("Spot") },
    });
    const snap = await ob.snapshot(SCOPE);

    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: snap },
          React.createElement(OwnerRecordScreen, {
            id: ownerLocalId,
            baseUrl: BASE_URL,
            role: "field_personnel",
            onOpenPet: vi.fn(),
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });
    expect(box.textContent).toContain("Field Capture");
    expect(
      [...box.querySelectorAll("button")].some(
        (b) => b.textContent === "Edit" || b.textContent?.includes("Remove"),
      ),
    ).toBe(false);

    await React.act(async () => {
      root.render(
        React.createElement(
          lr.OutboxSnapshotProvider,
          { value: snap },
          React.createElement(PetRecordScreen, {
            id: petLocalId,
            baseUrl: BASE_URL,
            role: "field_personnel",
            onOpenOwner: vi.fn(),
          }),
        ),
      );
    });
    expect(box.textContent).toContain("Spot");
    expect(
      [...box.querySelectorAll("button")].some(
        (b) => b.textContent === "Edit" || b.textContent?.includes("Remove"),
      ),
    ).toBe(false);

    const cachedOwner: DeviceOwnerDetail = {
      id: uuid(803),
      name: "Read Only",
      firstName: "Read",
      middleName: null,
      lastName: "Only",
      contactNumber: null,
      email: null,
      address: null,
      addressLine: null,
      barangayId: null,
      barangayName: null,
      registrationStatus: "verified",
      hasHouseholdLocation: false,
      missing: [],
      version: 1,
      archivedAt: null,
      archiveReason: null,
      pets: [],
    };
    await React.act(async () => {
      root.render(
        React.createElement(OfflineRecordChange, {
          kind: "owner",
          record: cachedOwner,
          role: "field_personnel",
        }),
      );
    });
    expect(box.textContent).toBe("");
  });
});
