// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const { viewer, listOwnersPage } = vi.hoisted(() => ({ viewer: vi.fn(), listOwnersPage: vi.fn() }));
vi.mock("@/lib/session/viewer", () => ({ getExplicitViewer: viewer }));
vi.mock("@/lib/data/repository", () => ({ listOwnersPage }));

import { searchOwnerSuggestions } from "@/app/actions/owner-suggestions";
import { SUGGESTION_LIMIT } from "@identipet/domain";

const owner = {
  id: "owner-1",
  fullName: "Jamie Reyes",
  archivedAt: null,
};

describe("owner suggestion action", () => {
  beforeEach(() => {
    viewer.mockReset();
    listOwnersPage
      .mockReset()
      .mockResolvedValue({ rows: [owner], total: 1, page: 1, pageSize: 10, pageCount: 1 });
  });

  it("uses a 10-row recent query when the input is empty", async () => {
    viewer.mockResolvedValue({ role: "administrator", active: true });
    expect(await searchOwnerSuggestions(" ")).toEqual([{ value: owner.id, label: owner.fullName }]);
    expect(listOwnersPage).toHaveBeenCalledWith(
      {},
      { page: 1, pageSize: SUGGESTION_LIMIT, order: "recent" },
    );
  });

  it("searches by the existing owner fields only for an authorized active editor or registrant", async () => {
    viewer.mockResolvedValue({ role: "administrator", active: true });
    await searchOwnerSuggestions("Reyes");
    expect(listOwnersPage).toHaveBeenCalledWith(
      { search: "Reyes" },
      { page: 1, pageSize: SUGGESTION_LIMIT, order: "name" },
    );
  });

  it("refuses inactive or unauthorized callers without querying owners", async () => {
    viewer.mockResolvedValue({ role: "field_personnel", active: true });
    await expect(searchOwnerSuggestions("Jamie")).rejects.toThrow();
    expect(listOwnersPage).not.toHaveBeenCalled();
  });
});
