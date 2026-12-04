// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actionMocks = vi.hoisted(() => ({
  issueStockTag: vi.fn(async () => ({ status: "success", message: "issued" })),
  issueTag: vi.fn(async () => ({ status: "success", message: "issued" })),
  searchPetsForTagging: vi.fn(async () => []),
}));

vi.mock("@/app/actions/tags", () => actionMocks);
vi.mock("@/lib/nfc/support", () => ({ useNfcSupport: () => "supported" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

import { BlankTagAssign } from "@/components/scan/blank-tag-assign";

describe("blank tag writer entry point", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("does not reserve a tag when the card mounts", () => {
    render(<BlankTagAssign />);

    expect(actionMocks.issueStockTag).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Write new tag" })).toBeInTheDocument();
  });
});
