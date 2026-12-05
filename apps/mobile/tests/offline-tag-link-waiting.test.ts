// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OfflineTagLink } from "../src/components/offline-tag-link";

/**
 * A tag from storage linked to an animal that is saved on this phone and still
 * waiting to sync: queued behind the capture's operation, as a tag picked on
 * the registration form is, so a pre-written tag needs no blank one.
 */

const m = vi.hoisted(() => ({
  enqueueTagLink: vi.fn(),
  tagLinks: vi.fn(),
  stockWithSavedCopy: vi.fn(),
  choose: null as ((id: string) => void) | null,
}));

const passChildren = vi.hoisted(
  () =>
    ({ children }: { children?: React.ReactNode }) =>
      children ?? null,
);
vi.mock("react-native", () => ({ View: passChildren }));
vi.mock("../src/components/text", () => ({
  Text: ({ children }: { children?: React.ReactNode }) => React.createElement("p", {}, children),
}));
vi.mock("../src/components/ui", () => ({
  Banner: ({ title, children }: { title: string; children?: React.ReactNode }) =>
    React.createElement("section", {}, title, children),
  Button: ({
    label,
    onPress,
    disabled,
  }: {
    label: string;
    onPress?: () => void;
    disabled?: boolean;
  }) => React.createElement("button", { onClick: onPress, disabled }, label),
  Card: passChildren,
  CardTitle: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("h2", {}, children),
  Hint: ({ children }: { children?: React.ReactNode }) =>
    React.createElement("small", {}, children),
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/components/select", () => ({
  Select: ({
    options,
    onChange,
  }: {
    options: { id: string; label: string }[];
    onChange: (id: string) => void;
  }) => {
    m.choose = onChange;
    return React.createElement(
      "ul",
      {},
      options.map((o) => React.createElement("li", { key: o.id }, o.label)),
    );
  },
}));
vi.mock("../src/tag-links", () => ({ enqueueTagLink: m.enqueueTagLink, tagLinks: m.tagLinks }));
vi.mock("../src/stock-cache", () => ({
  stockWithSavedCopy: m.stockWithSavedCopy,
  savedAgo: () => "2 minutes",
}));
vi.mock("../src/use-register", async () => {
  const react = await import("react");
  return {
    useIdentity: () => async () => ({
      baseUrl: "https://identipet.example",
      role: "administrator",
    }),
    useBrowse: (load: () => Promise<{ kind: string; data?: unknown }>) => {
      const [data, setData] = react.useState<unknown>(null);
      react.useEffect(() => {
        void load().then((r) => setData(r.kind === "ok" ? r.data : null));
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return { data, problem: null, loading: data === null, reload: () => undefined };
    },
  };
});
vi.mock("../src/use-session", () => ({ useSession: () => ({ session: { profileId: "staff" } }) }));
vi.mock("../src/queue-owner", () => ({ queueOwner: () => null, sendableBy: () => true }));

const TAG_ID = "3f0c2a8e-6d1b-4c55-9a7e-0b8c1d2e3f40";
let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.tagLinks.mockResolvedValue([]);
  m.enqueueTagLink.mockResolvedValue(undefined);
  m.stockWithSavedCopy.mockResolvedValue({
    kind: "ok",
    data: {
      savedAt: Date.now(),
      rows: [
        { id: TAG_ID, label: "CDO-000017", status: "active", issuedAt: null },
        { id: "taken-id", label: "CDO-000018", status: "active", issuedAt: null },
        { id: "issued-id", label: "CDO-000019", status: "issued", issuedAt: null },
        {
          id: "local-row",
          label: "CDO-000020",
          status: "active",
          issuedAt: null,
          offlineTagId: "num-1",
        },
      ],
    },
  });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  box.remove();
  vi.unstubAllGlobals();
});

async function show(onQueued = vi.fn()) {
  await React.act(async () =>
    root.render(
      React.createElement(OfflineTagLink, {
        baseUrl: "https://identipet.example",
        role: "administrator",
        target: { petClientOperationId: "pet-op-1" },
        petName: "Bantay",
        onQueued,
      }),
    ),
  );
  return onQueued;
}
async function choose(id: string) {
  await React.act(async () => m.choose!(id));
}
async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}

describe("Linking a tag from storage to a pet waiting to sync", () => {
  it("queues the link behind the capture, by the tag's permanent ID", async () => {
    const onQueued = await show();
    expect(box.textContent).toContain("Link a tag from storage");

    await choose(TAG_ID);
    await press("Link when it syncs");

    expect(m.enqueueTagLink).toHaveBeenCalledWith({
      petClientOperationId: "pet-op-1",
      petName: "Bantay",
      label: "CDO-000017",
      tagId: TAG_ID,
    });
    expect(onQueued).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain("Tag CDO-000017 will be linked");
    expect(box.textContent).toContain("once this animal reaches the register");
  });

  it("links a tag numbered on this phone by its numbering, not a permanent ID", async () => {
    await show();
    await choose("local-row");
    await press("Link when it syncs");

    expect(m.enqueueTagLink).toHaveBeenCalledWith(
      expect.objectContaining({ petClientOperationId: "pet-op-1", offlineTagId: "num-1" }),
    );
    expect(m.enqueueTagLink.mock.calls[0]![0]).not.toHaveProperty("tagId");
  });

  it("offers only confirmed tags no other queued link has taken", async () => {
    m.tagLinks.mockResolvedValue([
      { id: "q1", status: "pending", label: "CDO-000018", tagId: "taken-id", petId: "other" },
    ]);
    await show();

    expect(box.textContent).toContain("CDO-000017");
    expect(box.textContent).toContain("CDO-000020 · numbered on this phone");
    expect(box.textContent).not.toContain("CDO-000018");
    expect(box.textContent).not.toContain("CDO-000019");
  });

  it("shows the link already waiting for this capture instead of a second choice", async () => {
    m.tagLinks.mockResolvedValue([
      { id: "q2", status: "pending", label: "CDO-000017", petClientOperationId: "pet-op-1" },
    ]);
    await show();

    expect(box.textContent).toContain("Tag CDO-000017 will be linked");
    expect(box.querySelectorAll("button")).toHaveLength(0);
  });
});
