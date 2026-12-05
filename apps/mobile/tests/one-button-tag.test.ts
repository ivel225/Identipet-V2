// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TagAssign, type TagReplacement } from "../src/components/tag-assign";
import { ReplacementWriter, TagActions } from "../src/components/tag-actions";
import { ScanScreen } from "../src/screens/ScanScreen";
import { TagStorageScreen } from "../src/screens/TagStorageScreen";
import { PetCaptureScreen } from "../src/screens/PetCaptureScreen";

const m = vi.hoisted(() => ({
  issue: vi.fn(),
  confirm: vi.fn(),
  actOnTag: vi.fn(),
  resolve: vi.fn(),
  write: vi.fn(),
  read: vi.fn(),
  cancel: vi.fn(),
  prepare: vi.fn(),
  enqueue: vi.fn(),
  markWriting: vi.fn(),
  markWritten: vi.fn(),
  markConfirmed: vi.fn(),
  discard: vi.fn(),
  markNotWritten: vi.fn(),
  stock: vi.fn(),
  changed: vi.fn(),
  clipboard: vi.fn(),
  renamed: vi.fn(),
  stockList: vi.fn(),
  stockPage: vi.fn(),
  savePet: vi.fn(),
  seenLabels: vi.fn(),
  rememberLabels: vi.fn(),
  holdWrite: vi.fn(),
  releaseHold: vi.fn(),
}));
const children = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children,
);
vi.mock("react-native", () => ({
  View: children,
  AppState: {},
  Linking: {},
  Clipboard: { setString: m.clipboard },
}));
vi.mock("../src/components/text", () => ({ Text: children }));
vi.mock("../src/components/ui", () => ({
  Banner: ({ title, children: content }: { title: string; children: React.ReactNode }) =>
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
  Hint: children,
  Chip: ({ label, onPress }: { label: string; onPress: () => void }) =>
    React.createElement("button", { onClick: onPress }, label),
  PageHeader: children,
  EmptyState: children,
  List: children,
  ListRow: ({ title, meta }: { title: string; meta: string }) =>
    React.createElement("div", {}, title, " ", meta),
  Field: ({
    label,
    value,
    onChangeText,
  }: {
    label: string;
    value: string;
    onChangeText: (text: string) => void;
  }) =>
    React.createElement("input", {
      "aria-label": label,
      value,
      onInput: (event: React.FormEvent<HTMLInputElement>) =>
        onChangeText(event.currentTarget.value),
      onChange: () => undefined,
    }),
  useStyles: () => ({ bodyText: {} }),
}));
vi.mock("../src/api", () => ({
  issueStockTag: m.issue,
  confirmWrittenTag: m.confirm,
  actOnTag: m.actOnTag,
  resolveTag: m.resolve,
  renameTagId: m.renamed,
  searchPets: vi.fn(),
}));
vi.mock("../src/nfc", () => ({
  writeTagPayload: m.write,
  cancelRead: m.cancel,
  readTagPayload: m.read,
  checkNfc: async () => "ready",
}));
vi.mock("../src/tag-links", () => ({
  enqueueTagLink: m.enqueue,
  discardTagLinkForOfflineTag: vi.fn(),
}));
vi.mock("../src/stock-cache", () => ({
  savedStock: m.stock,
  seenStockLabels: m.seenLabels,
  rememberSeenStockLabels: m.rememberLabels,
  fetchStockAndKeep: m.stockList,
  stockWithSavedCopy: m.stockList,
  stockPageWithLocal: m.stockPage,
  savedAgo: () => "recently",
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "test-event" }));
vi.mock("../src/connectivity", () => ({ useReachable: () => true }));
vi.mock("../src/local-records", () => ({ useOutboxSnapshot: () => null }));
vi.mock("../src/components/search-start", () => ({ RecentChips: () => null }));
vi.mock("../src/components/sync-badge", () => ({ SyncBadge: () => null }));
vi.mock("../src/components/stock-tag-link", () => ({ StockTagLink: () => null }));
vi.mock("../src/components/identified-later", () => ({ IdentifiedLater: () => null }));
vi.mock("../src/outbox", () => ({ CaptureNotSaved: Error, enqueue: m.savePet }));
vi.mock("../src/photos", () => ({ capturePhoto: vi.fn(), enqueuePhoto: vi.fn() }));
vi.mock("../src/scroll-top", () => ({ useScrollTop: () => () => undefined }));
vi.mock("../src/screens/LocationCaptureScreen", () => ({ LocationCaptureScreen: () => null }));
vi.mock("../src/components/select", () => ({ Select: () => null }));
vi.mock("../src/components/page-footer", () => ({ PageFooter: () => null }));
vi.mock("../src/use-list-view", () => ({
  useListView: () => ({ page: 1, setPage: () => undefined }),
  useLocalPage: (rows: unknown[]) => ({
    rows,
    page: 1,
    pageCount: 1,
    total: rows.length,
    setPage: () => undefined,
  }),
}));
vi.mock("../src/offline-register", () => ({
  identifyOffline: vi.fn(),
  planOfflineScanBanners: () => ({ showIdentified: false, suppressServerError: false }),
}));
vi.mock("../src/scan-digest", () => ({ tokenDigest: vi.fn() }));
vi.mock("../src/offline-tags", () => ({
  holdOfflineTagWrite: () => () => m.releaseHold(),
  knownTagLabels: async () => ["CDO-000023"],
  registerTagLabels: async () => [],
  nextProposedLabel: () => "CDO-000024",
  prepareOfflineTag: m.prepare,
  markOfflineTagWriting: m.markWriting,
  markOfflineTagWritten: m.markWritten,
  markOfflineTagConfirmed: m.markConfirmed,
  discardOfflineTag: m.discard,
  markOfflineTagNotWritten: m.markNotWritten,
  setOfflineTagLabel: vi.fn(),
}));
vi.mock("../src/use-session", () => ({
  useSession: () => ({
    token: endpointToken,
    scope: null,
    session: { profileId: "staff", displayName: "Test staff" },
  }),
}));
vi.mock("../src/auth", () => ({
  viewerCan: (_session: unknown, role: string) => role !== "field_personnel",
  sessionCan: () => true,
}));
vi.mock("../src/use-theme", () => ({ useTheme: () => ({ color: {}, space: () => 0 }) }));
vi.mock("../src/unsaved", () => ({ UNSAVED_INPUT: "Unsaved form", useUnsavedChanges: vi.fn() }));

const endpointToken = async () => "test-token";
const label = "CDO-000024";
const payload = "identipet:v1:0123456789abcdef0123456789abcdef";
const issued = { tagId: "new-tag", label, payload };
const base = {
  baseUrl: "https://identipet.example",
  role: "administrator" as const,
  onDone: () => undefined,
};
let root: Root;
let box: HTMLDivElement;

function stockPage(rows: unknown[], local: unknown[] = []) {
  return {
    kind: "ok",
    data: {
      rows,
      total: rows.length,
      page: 1,
      pageCount: 1,
      readyCount: rows.length,
      local,
      savedAt: null,
      offline: false,
    },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  m.issue.mockResolvedValue({ kind: "issued", issued });
  m.write.mockResolvedValue({ kind: "written", locked: false });
  m.read.mockResolvedValue({ kind: "empty" });
  m.confirm.mockResolvedValue({ kind: "confirmed", label, linked: true, message: "Confirmed." });
  m.actOnTag.mockResolvedValue({ kind: "done", message: "Done." });
  m.prepare.mockResolvedValue({ id: "local-tag", payload });
  m.discard.mockResolvedValue(true);
  m.stockList.mockResolvedValue({ kind: "ok", data: { rows: [], savedAt: null } });
  m.stockPage.mockResolvedValue(stockPage([]));
  m.savePet.mockResolvedValue("new-pet-draft");
  m.seenLabels.mockReset().mockResolvedValue([]);
  m.rememberLabels.mockReset().mockResolvedValue(undefined);
  m.releaseHold.mockReset();
  m.holdWrite.mockReset().mockReturnValue(m.releaseHold);
  vi.stubGlobal("React", React);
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

async function render(props: Record<string, unknown> = {}) {
  await React.act(async () => root.render(React.createElement(TagAssign, { ...base, ...props })));
}

async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}

it("from storage, one press reserves, writes and activates, then offers the next tag", async () => {
  await render();
  expect(m.issue).not.toHaveBeenCalled();
  await press("Write new tag");

  expect(m.issue).toHaveBeenCalledTimes(1);
  expect(m.write).toHaveBeenCalledExactlyOnceWith(
    payload,
    expect.any(String),
    expect.objectContaining({ lock: false }),
  );
  expect(m.confirm).toHaveBeenCalledWith(payload, expect.anything(), undefined);
  expect(box.textContent).toContain(label);
  await press("Copy Tag ID");
  expect(m.clipboard).toHaveBeenCalledWith(label);
  expect(box.textContent).toContain("Write another tag");
});

it("activates and links to the pet already selected on its record", async () => {
  await render({ target: { id: "pet-one", name: "Test pet" }, writeLabel: "Write new NFC tag" });
  await press("Write new NFC tag");

  expect(m.confirm).toHaveBeenCalledExactlyOnceWith(payload, expect.anything(), "pet-one");
  expect(box.textContent).toContain("Confirmed.");
});

it("saves a local number and queues the draft pet link before touching the chip", async () => {
  m.issue.mockRejectedValue(new Error("Network request failed"));
  await render({
    target: { petClientOperationId: "operation-one", name: "Test draft" },
    writeLabel: "Write new NFC tag",
  });
  await press("Write new NFC tag");

  expect(m.prepare).toHaveBeenCalledBefore(m.write);
  expect(m.enqueue).toHaveBeenCalledWith({
    petClientOperationId: "operation-one",
    petName: "Test draft",
    label,
    offlineTagId: "local-tag",
  });
  expect(m.enqueue).toHaveBeenCalledBefore(m.write);
  expect(m.markWriting).toHaveBeenCalledBefore(m.write);
  expect(m.markConfirmed).toHaveBeenCalledAfter(m.write);
});

it("identifies an occupied collar and releases only the unused reservation", async () => {
  m.write.mockResolvedValueOnce({
    kind: "occupied",
    existingPayload: "identipet:v1:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
  m.resolve.mockResolvedValueOnce({
    kind: "resolved",
    resolution: { result: "known", pet: { name: "Existing pet" } },
  });
  await render();
  await press("Write new tag");

  expect(m.confirm).not.toHaveBeenCalled();
  expect(m.actOnTag).toHaveBeenCalledWith(
    "new-tag",
    "release_unwritten",
    expect.anything(),
    expect.anything(),
  );
  expect(box.textContent).toContain("Existing pet");
});

it("retries the same reservation after the chip might already hold its payload", async () => {
  m.write.mockResolvedValueOnce({
    kind: "error",
    writeStarted: true,
    message: "Hold the same tag.",
  });
  await render();
  await press("Write new tag");
  await press("Retry");

  expect(m.issue).toHaveBeenCalledTimes(1);
  expect(m.write).toHaveBeenCalledTimes(2);
  expect(m.actOnTag).not.toHaveBeenCalled();
});

it("passes samePayloadOnly when retrying without a chip UID and expectedChipId when one was seen", async () => {
  m.write.mockResolvedValueOnce({
    kind: "error",
    writeStarted: true,
    message: "Hold the same tag.",
  });
  await render();
  await press("Write new tag");
  await press("Retry");

  expect(m.write.mock.calls[1]?.[2]).toMatchObject({ samePayloadOnly: true });

  await React.act(async () => root.render(React.createElement(TagAssign, { ...base, key: "uid" })));
  m.write.mockClear();
  m.write.mockResolvedValueOnce({
    kind: "error",
    writeStarted: true,
    chipId: "04AABBCC",
    message: "Hold the same tag.",
  });
  await press("Write new tag");
  await press("Retry");

  expect(m.write.mock.calls[1]?.[2]).toMatchObject({
    expectedChipId: "04AABBCC",
    samePayloadOnly: false,
  });
});

it("does not hold another chip when retrying a failed activation", async () => {
  m.confirm.mockResolvedValueOnce({ kind: "offline", message: "No signal" });
  await render();
  await press("Write new tag");
  await press("Retry");

  expect(m.write).toHaveBeenCalledTimes(1);
  expect(m.confirm).toHaveBeenCalledTimes(2);
});

it("releases a reservation returned after Cancel, without opening NFC", async () => {
  const response = Promise.withResolvers<unknown>();
  m.issue.mockReturnValueOnce(response.promise);
  await render();
  await press("Write new tag");
  await press("Cancel");
  await React.act(async () => response.resolve({ kind: "issued", issued }));

  expect(m.write).not.toHaveBeenCalled();
  expect(m.actOnTag).toHaveBeenCalledWith(
    "new-tag",
    "release_unwritten",
    expect.anything(),
    expect.anything(),
  );
});

it("swaps an old collar only after the replacement has been written and activated", async () => {
  m.confirm.mockResolvedValueOnce({
    kind: "confirmed",
    label,
    linked: false,
    message: "Confirmed.",
  });
  function CollarRecord() {
    const [replacement, setReplacement] = React.useState<TagReplacement | null>(null);
    return replacement
      ? React.createElement(ReplacementWriter, {
          ...base,
          replacement,
          target: { id: "pet-one", name: "Test pet" },
          onConfirmed: () => undefined,
        })
      : React.createElement(TagActions, {
          tag: { id: "old-tag", label: "CDO-000012", status: "active", issuedAt: null },
          identity: async () => ({ ...base, accessToken: await endpointToken() }),
          onChanged: () => undefined,
          onReplacementRequested: setReplacement,
          canWriteNew: true,
        });
  }
  await React.act(async () => root.render(React.createElement(CollarRecord)));
  await press("Replace with a new tag");
  await press("Damaged collar tag");
  expect(m.issue).not.toHaveBeenCalled();
  await press("Replace and write new tag");

  expect(m.write).toHaveBeenCalledTimes(1);
  expect(m.write).toHaveBeenCalledBefore(m.confirm);
  expect(m.confirm).toHaveBeenCalledBefore(m.actOnTag);
  expect(m.actOnTag).toHaveBeenCalledWith(
    "old-tag",
    "replace_from_storage",
    { reason: "Damaged collar tag", storageId: label },
    expect.anything(),
  );
});

it("uses local numbering when an existing pet's online reservation throws", async () => {
  m.issue.mockRejectedValueOnce(new Error("Network request failed"));
  await render({ target: { id: "pet-one", name: "Test pet" } });
  await press("Write new tag");

  expect(m.prepare).toHaveBeenCalledBefore(m.write);
  expect(m.enqueue).toHaveBeenCalledWith({
    petId: "pet-one",
    petName: "Test pet",
    label,
    offlineTagId: "local-tag",
  });
  expect(m.markConfirmed).toHaveBeenCalledAfter(m.write);
});

it("Tag Storage activates a collar and refreshes the stock list on one button press", async () => {
  m.stockPage
    .mockResolvedValueOnce(stockPage([]))
    .mockResolvedValue(stockPage([{ id: "new-tag", status: "active", label, issuedAt: null }]));
  await React.act(async () =>
    root.render(
      React.createElement(TagStorageScreen, {
        baseUrl: base.baseUrl,
        role: base.role,
      }),
    ),
  );
  expect(m.issue).not.toHaveBeenCalled();
  await press("Write new tag");

  expect(m.write).toHaveBeenCalledTimes(1);
  expect(m.stockPage).toHaveBeenCalledTimes(2);
  expect(box.textContent).toContain("Ready to link");
});

it("pet capture saves a draft and starts its tag writer from the same press", async () => {
  await React.act(async () =>
    root.render(
      React.createElement(PetCaptureScreen, {
        baseUrl: base.baseUrl,
        role: base.role,
        owner: { kind: "draft", clientOperationId: "draft-owner" },
        householdName: "Test household",
        onDone: () => undefined,
      }),
    ),
  );
  const name = box.querySelector<HTMLInputElement>('input[aria-label="Name"]');
  if (!name) throw new Error("Pet name field missing");
  await React.act(async () => {
    name.value = "Test puppy";
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Male");
  await press("Write new NFC tag");

  expect(m.savePet).toHaveBeenCalledWith(
    expect.objectContaining({
      entity: "pet_draft",
      ownerClientOperationId: "draft-owner",
      payload: expect.objectContaining({ sex: "male" }),
    }),
  );
  expect(m.savePet).toHaveBeenCalledBefore(m.write);
  expect(m.enqueue).toHaveBeenCalledWith(
    expect.objectContaining({ petClientOperationId: "new-pet-draft", offlineTagId: "local-tag" }),
  );
  expect(m.write).toHaveBeenCalledTimes(1);
});

it("pet capture needs Male or Female before it saves or starts a tag writer", async () => {
  await React.act(async () =>
    root.render(
      React.createElement(PetCaptureScreen, {
        baseUrl: base.baseUrl,
        role: base.role,
        owner: { kind: "draft", clientOperationId: "draft-owner" },
        householdName: "Test household",
        onDone: () => undefined,
      }),
    ),
  );
  const name = box.querySelector<HTMLInputElement>('input[aria-label="Name"]');
  if (!name) throw new Error("Pet name field missing");
  await React.act(async () => {
    name.value = "Test puppy";
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await press("Write new NFC tag");

  expect(box.textContent).toContain("Choose Male or Female.");
  expect(box.textContent).not.toContain("Unknown");
  expect(m.savePet).not.toHaveBeenCalled();
  expect(m.write).not.toHaveBeenCalled();
});

it("does not offer a writer to Field Personnel", async () => {
  await render({ role: "field_personnel" });
  expect(box.querySelector("button")).toBeNull();
  expect(m.issue).not.toHaveBeenCalled();
});
it("normalises a lowercase custom ID and writes it offline without renaming", async () => {
  m.issue.mockResolvedValueOnce({ kind: "offline", message: "No signal" });
  await render({ initialSettings: { label: "cdo-000025", lock: false } });
  await press("Write new tag");

  expect(m.prepare).toHaveBeenCalledWith("CDO-000025", expect.anything());
  expect(m.renamed).not.toHaveBeenCalled();
  expect(m.write).toHaveBeenCalledTimes(1);
  expect(box.textContent).toContain("CDO-000025");
});

it("shows the stock ID and lets staff close if the pet already has a tag", async () => {
  m.confirm.mockResolvedValueOnce({ kind: "refused", message: "The pet has a live tag." });
  m.resolve.mockResolvedValueOnce({
    kind: "resolved",
    resolution: { result: "unassigned", label, awaitingVerification: false },
  });
  const onDone = vi.fn();
  await render({ target: { id: "pet-one", name: "Test pet" }, onDone });
  await press("Write new tag");

  expect(box.textContent).toContain("Active in tag storage");
  expect(box.textContent).toContain(label);
  await press("Close");
  expect(onDone).toHaveBeenCalledTimes(1);
  expect(m.actOnTag).not.toHaveBeenCalled();
});

it("uses the older server action only after the release endpoint returns 400", async () => {
  m.write.mockResolvedValueOnce({ kind: "cancelled" });
  m.actOnTag.mockResolvedValueOnce({ kind: "refused", status: 400, message: "Unknown action" });
  await render();
  await press("Write new tag");

  expect(m.actOnTag.mock.calls.map(([, action]) => action)).toEqual([
    "release_unwritten",
    "remove",
  ]);
});

it("Scan can write directly and offers one write action after a blank scan", async () => {
  await React.act(async () =>
    root.render(React.createElement(ScanScreen, { ...base, onOpenPet: () => undefined })),
  );
  await press("Write new tag");
  expect(m.read).not.toHaveBeenCalled();
  expect(m.write).toHaveBeenCalledTimes(1);
  await press("Close");
  await press("Scan a tag");
  expect(m.issue).toHaveBeenCalledTimes(1);
  await press("Write ID to this tag");
  expect(m.read).toHaveBeenCalledTimes(1);
  expect(m.write).toHaveBeenCalledTimes(2);
  expect(m.confirm).toHaveBeenCalledTimes(2);
});

it("explains a pet-link storage failure and leaves the collar unwritten until retry", async () => {
  m.issue.mockRejectedValue(new Error("Network request failed"));
  m.enqueue.mockRejectedValueOnce(new Error("Storage unavailable"));
  await render({ target: { id: "pet-one", name: "Test pet" } });
  await press("Write new tag");

  expect(m.write).not.toHaveBeenCalled();
  expect(m.markConfirmed).not.toHaveBeenCalled();
  expect(m.discard).toHaveBeenCalledWith("local-tag");
  expect(box.textContent).toContain("Could not save the link to Test pet on this phone.");

  await press("Retry");
  expect(m.enqueue).toHaveBeenCalledBefore(m.write);
  expect(m.write).toHaveBeenCalledTimes(1);
  expect(m.markConfirmed).toHaveBeenCalledAfter(m.write);
});

it("releases the offline write hold before discarding an unwritten offline tag", async () => {
  m.issue.mockResolvedValueOnce({ kind: "offline", message: "No signal" });
  m.write.mockResolvedValueOnce({ kind: "cancelled" });
  await render();
  await press("Write new tag");

  expect(m.markNotWritten).toHaveBeenCalledBefore(m.releaseHold);
  expect(m.releaseHold).toHaveBeenCalledBefore(m.discard);
});

it("does not write the chip when the animal already has a tag waiting to link", async () => {
  m.issue.mockRejectedValue(new Error("Network request failed"));
  const waiting = new Error(
    "This animal already has a tag waiting to link (CDO-000050). To use a different tag, discard that one in the Queue first.",
  );
  waiting.name = "TagLinkWaitingError";
  m.enqueue.mockRejectedValueOnce(waiting);
  await render({ target: { id: "pet-one", name: "Test pet" } });
  await press("Write new tag");

  expect(m.write).not.toHaveBeenCalled();
  expect(m.discard).toHaveBeenCalledWith("local-tag");
  expect(box.textContent).toContain("Not written");
  expect(box.textContent).toContain("already has a tag waiting to link (CDO-000050)");
  expect(box.textContent).toContain("The app did not write this tag.");
  // Asking again would be refused the same way: no Retry.
  expect([...box.querySelectorAll("button")].some((b) => b.textContent === "Retry")).toBe(false);
});

it("keeps reporting busy after a write that may have reached the chip, so the page keeps Retry", async () => {
  // A page closes its writer when it reports the write over (RecordScreens
  // `writerEvents`). After an interrupted write the chip may already hold the
  // code, so the writer must stay "busy" until it is finished or closed.
  const onBusyChange = vi.fn();
  const lastBusy = () => onBusyChange.mock.calls.at(-1)?.[0];
  m.write.mockResolvedValueOnce({
    kind: "error",
    writeStarted: true,
    message: "Hold the same tag.",
  });
  await render({ target: { id: "pet-one", name: "Test pet" }, onBusyChange });
  await press("Write new tag");
  expect(onBusyChange).toHaveBeenCalledWith(true);
  expect(lastBusy()).toBe(true);
  expect(box.textContent).toContain("Hold the same tag.");
  expect([...box.querySelectorAll("button")].some((b) => b.textContent === "Retry")).toBe(true);

  // Written now, but activation fails: the chip holds the code, still busy.
  m.write.mockResolvedValueOnce({ kind: "written", locked: false });
  m.confirm.mockResolvedValueOnce({ kind: "refused", message: "Activation refused." });
  m.resolve.mockResolvedValueOnce({ kind: "offline", message: "No signal." });
  await press("Retry");
  expect(box.textContent).toContain("Tag activation incomplete");
  expect(lastBusy()).toBe(true);

  // Retrying the activation and failing again keeps it busy (retryConfirmation).
  m.confirm.mockResolvedValueOnce({ kind: "refused", message: "Activation refused." });
  m.resolve.mockResolvedValueOnce({ kind: "offline", message: "No signal." });
  await press("Retry");
  expect(box.textContent).toContain("Tag activation incomplete");
  expect(lastBusy()).toBe(true);

  // Once activation goes through, the write is over.
  m.confirm.mockResolvedValueOnce({
    kind: "confirmed",
    label,
    linked: true,
    message: "Confirmed.",
  });
  await press("Retry");
  expect(box.textContent).toContain("Tag verified");
  expect(lastBusy()).toBe(false);
});
