// @vitest-environment node
import { expect, it, vi } from "vitest";

const { rpc, from } = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(() => {
    throw new Error("Auxiliary pet read unavailable");
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ rpc, from }),
}));

import { setPetPhotoPath } from "@/lib/data/writes.supabase";

it("returns the committed photo link without relying on a follow-up pet read", async () => {
  rpc.mockResolvedValue({
    data: [
      {
        status: "linked",
        updated_at: "2026-11-23T07:00:00Z",
        previous_photo_path: "old.png",
      },
    ],
    error: null,
  });
  await expect(setPetPhotoPath("pet-test-id", "new.png", null, false)).resolves.toEqual({
    status: "linked",
    updatedAt: "2026-11-23T07:00:00Z",
    previousPhotoPath: "old.png",
  });
  expect(rpc).toHaveBeenCalledWith("link_pet_photo", {
    p_pet_id: "pet-test-id",
    p_photo_path: "new.png",
  });
  expect(from).not.toHaveBeenCalled();
});
