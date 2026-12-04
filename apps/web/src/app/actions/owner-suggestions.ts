"use server";

import { can, SUGGESTION_LIMIT } from "@identipet/domain";
import { listOwnersPage } from "@/lib/data/repository";
import { getExplicitViewer } from "@/lib/session/viewer";

export interface OwnerSuggestionOption {
  value: string;
  label: string;
}

/** Search a bounded owner page for the pet form's async combobox. */
export async function searchOwnerSuggestions(query: unknown): Promise<OwnerSuggestionOption[]> {
  const viewer = await getExplicitViewer();
  if (!viewer || !viewer.active) throw new Error("Your session is not active. Sign in again.");
  if (!can(viewer, "register_records") && !can(viewer, "edit_verified_records")) {
    throw new Error("You do not have permission to search owners for a pet record.");
  }

  const search = typeof query === "string" ? query.trim().slice(0, 80) : "";
  const result = await listOwnersPage(search ? { search } : {}, {
    page: 1,
    pageSize: SUGGESTION_LIMIT,
    order: search ? "name" : "recent",
  });
  return result.rows.map((owner) => ({ value: owner.id, label: owner.fullName }));
}
