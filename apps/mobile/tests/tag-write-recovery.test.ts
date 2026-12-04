// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TNF_WELL_KNOWN = 0x01 as const;

type PhysicalTag = {
  id?: string;
  holds: string | null;
  writes: number;
};

const nfcState = vi.hoisted(() => ({
  active: { holds: null, writes: 0 } as PhysicalTag,
  readBackThrows: null as unknown,
  writeThrows: null as unknown,
  cachedMissing: false,
}));

const apiMock = vi.hoisted(() => ({
  issue: vi.fn(),
  confirm: vi.fn(),
  actOnTag: vi.fn(),
  resolve: vi.fn(),
  renamed: vi.fn(),
}));

const children = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children,
);

vi.mock("react-native", () => ({
  Platform: { OS: "android" },
  View: children,
  Clipboard: { setString: vi.fn() },
}));

vi.mock("react-native-nfc-manager", () => {
  const decodeText = (data: Uint8Array) => {
    const langLength = data[0] & 0x3f;
    return new TextDecoder().decode(data.slice(1 + langLength));
  };
  const message = (text: string | null) =>
    text === null
      ? undefined
      : {
          ndefMessage: [
            {
              tnf: TNF_WELL_KNOWN,
              type: [0x54],
              payload: [2, 101, 110, ...new TextEncoder().encode(text)],
            },
          ],
        };

  return {
    default: {
      start: async () => undefined,
      isSupported: async () => true,
      isEnabled: async () => true,
      registerTagEvent: async () => undefined,
      setEventListener: () => undefined,
      requestTechnology: async () => undefined,
      cancelTechnologyRequest: async () => undefined,
      getTag: async () => ({
        ...(nfcState.active.id ? { id: nfcState.active.id } : {}),
        ...(nfcState.cachedMissing ? {} : (message(nfcState.active.holds) ?? {})),
      }),
      ndefHandler: {
        writeNdefMessage: async (bytes: { text: string }[]) => {
          if (nfcState.writeThrows) throw nfcState.writeThrows;
          nfcState.active.writes += 1;
          nfcState.active.holds = bytes[0]!.text;
        },
        getNdefMessage: async () => {
          if (nfcState.active.writes && nfcState.readBackThrows) throw nfcState.readBackThrows;
          return message(nfcState.active.holds) ?? null;
        },
        makeReadOnly: async () => undefined,
      },
    },
    NfcTech: { Ndef: "Ndef" },
    NfcEvents: { DiscoverTag: "NfcManagerDiscoverTag" },
    NfcError: {
      UserCancel: class UserCancel extends Error {},
      SessionInvalidated: class SessionInvalidated extends Error {},
    },
    Ndef: {
      TNF_WELL_KNOWN,
      RTD_TEXT: "T",
      RTD_URI: "U",
      textRecord: (text: string) => ({ text }),
      encodeMessage: (records: { text: string }[]) => records,
      isType: (record: { tnf: number; type: number[] | string }, tnf: number, type: string) => {
        const recordType =
          typeof record.type === "string"
            ? record.type
            : String.fromCharCode(...(record.type as number[]));
        return record.tnf === tnf && recordType === type;
      },
      text: { decodePayload: decodeText },
      uri: {
        decodePayload: (data: Uint8Array) => new TextDecoder().decode(data.slice(1)),
      },
    },
  };
});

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
}));

vi.mock("../src/api", () => ({
  issueStockTag: apiMock.issue,
  confirmWrittenTag: apiMock.confirm,
  actOnTag: apiMock.actOnTag,
  resolveTag: apiMock.resolve,
  renameTagId: apiMock.renamed,
  searchPets: vi.fn(),
}));
vi.mock("../src/tag-links", () => ({
  enqueueTagLink: vi.fn(),
  discardTagLinkForOfflineTag: vi.fn(),
}));
vi.mock("../src/stock-cache", () => ({
  savedStock: async () => null,
  seenStockLabels: async () => [],
  rememberSeenStockLabels: async () => undefined,
}));
vi.mock("../src/offline-register", () => ({ identifyOffline: vi.fn() }));
vi.mock("../src/scan-digest", () => ({ tokenDigest: vi.fn() }));
vi.mock("../src/offline-tags", () => ({
  holdOfflineTagWrite: () => () => undefined,
  knownTagLabels: async () => [],
  registerTagLabels: async () => [],
  nextProposedLabel: () => "CDO-000024",
  prepareOfflineTag: vi.fn(),
  markOfflineTagWriting: vi.fn(),
  markOfflineTagWritten: vi.fn(),
  markOfflineTagConfirmed: vi.fn(),
  discardOfflineTag: vi.fn(),
  markOfflineTagNotWritten: vi.fn(),
}));
vi.mock("../src/use-session", () => ({
  useSession: () => ({
    token: async () => "test-token",
    scope: null,
    session: { profileId: "staff", displayName: "Test staff" },
  }),
}));
vi.mock("../src/auth", () => ({
  viewerCan: (_session: unknown, role: string) => role !== "field_personnel",
}));
vi.mock("../src/unsaved", () => ({ useUnsavedChanges: vi.fn() }));

const { TagAssign } = await import("../src/components/tag-assign");
const { writeTagPayload } = await import("../src/nfc");

const PAYLOAD = "identipet:v1:0123456789abcdef0123456789abcdef";
const ISSUED = { tagId: "new-tag", label: "CDO-000024", payload: PAYLOAD };

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  nfcState.active = { holds: null, writes: 0 };
  nfcState.readBackThrows = null;
  nfcState.writeThrows = null;
  nfcState.cachedMissing = false;
  apiMock.issue.mockResolvedValue({ kind: "issued", issued: ISSUED });
  apiMock.confirm.mockResolvedValue({
    kind: "confirmed",
    label: ISSUED.label,
    linked: false,
    message: "Confirmed.",
  });
  apiMock.actOnTag.mockResolvedValue({ kind: "done", message: "Done." });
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

async function renderWriter() {
  await React.act(async () =>
    root.render(
      React.createElement(TagAssign, {
        baseUrl: "https://identipet.example",
        role: "administrator",
        onDone: () => undefined,
      }),
    ),
  );
}

async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}

describe("interrupted NFC write recovery", () => {
  it("refuses an unknown written tag and releases its reservation without offering rewrite", async () => {
    const existing = "other system tag";
    nfcState.active = { holds: existing, writes: 0 };
    apiMock.resolve.mockResolvedValue({ kind: "resolved", resolution: { result: "unknown" } });
    await renderWriter();
    await press("Write new tag");
    expect(nfcState.active.holds).toBe(existing);
    expect(nfcState.active.writes).toBe(0);
    expect(apiMock.actOnTag).toHaveBeenCalledWith(
      ISSUED.tagId,
      "release_unwritten",
      expect.anything(),
      expect.anything(),
    );
    expect(box.textContent).not.toContain("Rewrite unrecognised tag");
  });
  it("releases the unused ID when discovery omits an occupied live message", async () => {
    const existing = "identipet:v1:0000000000000000000000000000beef";
    nfcState.active = { holds: existing, writes: 0 };
    nfcState.cachedMissing = true;
    await renderWriter();
    await press("Write new tag");
    expect(nfcState.active.holds).toBe(existing);
    expect(nfcState.active.writes).toBe(0);
    expect(apiMock.actOnTag).toHaveBeenCalledWith(
      ISSUED.tagId,
      "release_unwritten",
      expect.anything(),
      expect.anything(),
    );
    expect(apiMock.confirm).not.toHaveBeenCalled();
  });
  it("does not write the retained chip code onto a second blank collar after an interrupted write without chip UIDs", async () => {
    const collar1: PhysicalTag = { holds: null, writes: 0 };
    const collar2: PhysicalTag = { holds: null, writes: 0 };

    nfcState.active = collar1;
    nfcState.readBackThrows = new Error("Tag connection lost");
    await renderWriter();
    await press("Write new tag");

    expect(collar1.holds).toBe(PAYLOAD);
    expect(collar1.writes).toBe(1);

    // Worker switches to a second blank collar by mistake and taps Retry.
    nfcState.readBackThrows = null;
    nfcState.active = collar2;
    await press("Retry");

    expect(collar2.holds).toBeNull();
    expect(collar2.writes).toBe(0);
    expect(box.textContent).toContain("Hold the same tag");
    expect(apiMock.confirm).not.toHaveBeenCalled();

    // Worker puts the original collar back and finishes cleanly.
    nfcState.active = collar1;
    await press("Retry");

    expect(collar1.writes).toBe(1);
    expect(apiMock.confirm).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain("Tag verified");
  });

  it("binds interrupted write retry to the original chip UID and refuses a different blank collar", async () => {
    const collar1: PhysicalTag = { id: "04AABBCC", holds: null, writes: 0 };
    const collar2: PhysicalTag = { id: "04DDEEFF", holds: null, writes: 0 };

    nfcState.active = collar1;
    nfcState.readBackThrows = new Error("Tag connection lost");
    await renderWriter();
    await press("Write new tag");

    expect(collar1.holds).toBe(PAYLOAD);
    nfcState.readBackThrows = null;
    nfcState.active = collar2;
    await press("Retry");

    expect(collar2.holds).toBeNull();
    expect(collar2.writes).toBe(0);
    expect(box.textContent).toContain("different tag");
    expect(apiMock.confirm).not.toHaveBeenCalled();

    nfcState.active = collar1;
    await press("Retry");

    expect(apiMock.confirm).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain("Tag verified");
  });

  it("allows retrying a write onto the exact same chip UID if the first write failed before landing", async () => {
    const collar1: PhysicalTag = { id: "04AABBCC", holds: null, writes: 0 };
    const collar2: PhysicalTag = { id: "04DDEEFF", holds: null, writes: 0 };
    const collarNoUid: PhysicalTag = { holds: null, writes: 0 };

    nfcState.active = collar1;
    nfcState.writeThrows = new Error("Tag connection lost mid-write");
    await renderWriter();
    await press("Write new tag");

    expect(collar1.holds).toBeNull();
    nfcState.writeThrows = null;

    nfcState.active = collar2;
    await press("Retry");
    expect(collar2.holds).toBeNull();
    expect(collar2.writes).toBe(0);

    nfcState.active = collarNoUid;
    await press("Retry");
    expect(collarNoUid.holds).toBeNull();
    expect(collarNoUid.writes).toBe(0);

    nfcState.active = collar1;
    await press("Retry");
    expect(collar1.holds).toBe(PAYLOAD);
    expect(collar1.writes).toBe(1);
    expect(apiMock.confirm).toHaveBeenCalledTimes(1);
  });

  it("writeTagPayload enforces expectedChipId and samePayloadOnly", async () => {
    nfcState.active = { id: "04ddeeff", holds: null, writes: 0 };
    const wrongChip = await writeTagPayload(PAYLOAD, "Hold", {
      lock: false,
      expectedChipId: "04AABBCC",
    });
    expect(wrongChip).toMatchObject({ kind: "error", writeStarted: false });
    expect(nfcState.active.writes).toBe(0);

    nfcState.active = { holds: null, writes: 0 };
    const missingChipIdBlank = await writeTagPayload(PAYLOAD, "Hold", {
      lock: false,
      expectedChipId: "04AABBCC",
    });
    expect(missingChipIdBlank).toEqual({ kind: "empty" });
    expect(nfcState.active.writes).toBe(0);

    nfcState.active = { id: " 04aabbcc ", holds: null, writes: 0 };
    const matchingChip = await writeTagPayload(PAYLOAD, "Hold", {
      lock: false,
      expectedChipId: "04AABBCC",
    });
    expect(matchingChip).toEqual({ kind: "written", locked: false, chipId: "04AABBCC" });
    expect(nfcState.active.writes).toBe(1);
  });
});
