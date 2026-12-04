// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StockTagLink } from "../src/components/stock-tag-link";

/**
 * A stock tag linked from its scan result, with no signal, is queued by the
 * tag's permanent ID — not by its printed label. A label can be renamed or
 * reused before the phone is back; the permanent ID always names the collar
 * that was scanned (POST /api/tags/:id/link, already used by tag-links.ts).
 */

const m = vi.hoisted(() => ({
  searchPets: vi.fn(),
  linkTagToPet: vi.fn(),
  enqueueTagLink: vi.fn(),
  tagLinks: vi.fn(),
  savedStock: vi.fn(),
  refreshStockQuietly: vi.fn(),
  offlinePets: [] as unknown[],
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
  Field: () => null,
  List: passChildren,
  ListRow: ({ title, onPress }: { title: string; onPress?: () => void }) =>
    React.createElement("button", { onClick: onPress }, title),
  useStyles: () => new Proxy({}, { get: () => ({}) }),
}));
vi.mock("../src/api", () => ({ searchPets: m.searchPets, linkTagToPet: m.linkTagToPet }));
vi.mock("../src/auth", () => ({ viewerCan: () => true }));
vi.mock("../src/picker-suggestions", () => ({
  useOfflinePetSuggestions: (active: boolean) => ({
    loading: false,
    accessBlocked: false,
    poolCount: active ? m.offlinePets.length : 0,
    pets: active ? m.offlinePets : [],
  }),
}));
vi.mock("../src/queue-owner", () => ({ queueOwner: () => null, sendableBy: () => true }));
vi.mock("../src/tag-links", () => ({ enqueueTagLink: m.enqueueTagLink, tagLinks: m.tagLinks }));
vi.mock("../src/stock-cache", () => ({
  savedStock: m.savedStock,
  refreshStockQuietly: m.refreshStockQuietly,
}));
const token = async () => "test-token";
vi.mock("../src/use-session", () => ({
  useSession: () => ({
    token,
    session: { profileId: "staff", displayName: "Test staff", capabilities: ["manage_tags"] },
  }),
}));

const BASE = "https://identipet.example";
const LABEL = "CDO-000017";
const TAG_ID = "3f0c2a8e-6d1b-4c55-9a7e-0b8c1d2e3f40";
const bantay = {
  id: "8a1d6c3e-2b4f-4d9a-8e7c-1f2a3b4c5d6e",
  name: "Bantay",
  species: "dog",
  ownerName: "Maria Santos",
  hasLiveTag: false,
};

let root: Root;
let box: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  m.offlinePets = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  m.tagLinks.mockResolvedValue([]);
  m.enqueueTagLink.mockResolvedValue(undefined);
  m.refreshStockQuietly.mockResolvedValue(undefined);
  m.savedStock.mockResolvedValue({
    savedAt: Date.now(),
    rows: [
      { id: "0d9e8f7a-1b2c-4d3e-8f4a-5b6c7d8e9f01", label: "CDO-000016", status: "active" },
      { id: TAG_ID, label: LABEL, status: "active", issuedAt: null },
    ],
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

async function show() {
  await React.act(async () =>
    root.render(
      React.createElement(StockTagLink, { label: LABEL, baseUrl: BASE, role: "administrator" }),
    ),
  );
}
async function press(label: string) {
  const button = [...box.querySelectorAll("button")].find((el) => el.textContent === label);
  if (!button) throw new Error(`Missing ${label} button in: ${box.textContent}`);
  await React.act(async () => button.click());
}

describe("Linking a stock tag with no signal", () => {
  it("queues the link by the tag's permanent ID when the office cannot be reached", async () => {
    m.searchPets.mockResolvedValue({ kind: "results", pets: [bantay] });
    m.linkTagToPet.mockResolvedValue({ kind: "offline", message: "Could not reach the server." });
    await show();

    await press("Bantay");

    expect(m.enqueueTagLink).toHaveBeenCalledTimes(1);
    expect(m.enqueueTagLink).toHaveBeenCalledWith(
      expect.objectContaining({ petId: bantay.id, label: LABEL, tagId: TAG_ID }),
    );
    expect(box.textContent).toContain("Saved on this phone");
  });

  it("queues an animal captured on this phone with the tag's permanent ID", async () => {
    m.searchPets.mockResolvedValue({ kind: "offline", message: "Could not reach the server." });
    m.offlinePets = [{ ...bantay, id: "local-pet", petClientOperationId: "pet-op-1" }];
    await show();

    await press("Bantay");

    expect(m.linkTagToPet).not.toHaveBeenCalled();
    expect(m.enqueueTagLink).toHaveBeenCalledWith(
      expect.objectContaining({ petClientOperationId: "pet-op-1", label: LABEL, tagId: TAG_ID }),
    );
  });

  it("refreshes the saved Tag storage list while the scan result is open, so the ID is current", async () => {
    m.searchPets.mockResolvedValue({ kind: "results", pets: [bantay] });
    await show();

    expect(m.refreshStockQuietly).toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: BASE }),
      expect.objectContaining({ force: true }),
    );
  });

  it("queues nothing, and says why, when this phone cannot tell which tag the label names", async () => {
    m.searchPets.mockResolvedValue({ kind: "results", pets: [bantay] });
    m.linkTagToPet.mockResolvedValue({ kind: "offline", message: "Could not reach the server." });
    m.savedStock.mockResolvedValue({ savedAt: Date.now(), rows: [] });
    await show();

    await press("Bantay");

    expect(m.enqueueTagLink).not.toHaveBeenCalled();
    expect(box.textContent).toContain(`${LABEL} was not queued`);
  });

  it("treats a link already waiting for the same tag as a duplicate, even under another label", async () => {
    m.searchPets.mockResolvedValue({ kind: "results", pets: [bantay] });
    m.linkTagToPet.mockResolvedValue({ kind: "offline", message: "Could not reach the server." });
    m.tagLinks.mockResolvedValue([
      { id: "q1", status: "pending", label: "CDO-000099", tagId: TAG_ID, petId: "someone-else" },
    ]);
    await show();

    await press("Bantay");

    expect(m.enqueueTagLink).not.toHaveBeenCalled();
    expect(box.textContent).toContain("already has a link waiting in Queue");
  });

  it("links straight away by label while the office answers", async () => {
    m.searchPets.mockResolvedValue({ kind: "results", pets: [bantay] });
    m.linkTagToPet.mockResolvedValue({ kind: "linked", label: LABEL, message: "Tag linked." });
    await show();

    await press("Bantay");

    expect(m.linkTagToPet).toHaveBeenCalledWith(bantay.id, LABEL, expect.anything());
    expect(m.enqueueTagLink).not.toHaveBeenCalled();
  });
});
