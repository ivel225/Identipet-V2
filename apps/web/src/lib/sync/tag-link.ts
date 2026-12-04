import "server-only";

import { record as recordAudit, type AuditActor } from "@/lib/audit/record";
import { DATA_SOURCE } from "@/lib/data/source";
import { store } from "@/lib/data/store";
import type { TagAssignResult } from "@/lib/data/writes.types";
import { createClient } from "@/lib/supabase/server";

export interface TagIdAssignOutcome {
  result: TagAssignResult | "unavailable";
  label: string | null;
}

/**
 * Link a verified stock tag by its permanent tag ID, idempotently for the same pet.
 *
 * Delayed links from offline phones must not rely on a mutable printed label
 * alone; renaming or reusing a label elsewhere would otherwise attach the
 * wrong collar. A repeated link of the same active tag to the same animal
 * returns `linked` without recording a second audit entry.
 */
export async function assignTagByIdToPet(
  tagId: string,
  petId: string,
  actor: AuditActor | null,
): Promise<TagIdAssignOutcome> {
  if (DATA_SOURCE === "supabase") {
    const supabase = await createClient();
    const before = { petId: null };
    const after = { petId };
    const { data, error } = await supabase.rpc("assign_nfc_tag_by_id_audited", {
      p_tag_id: tagId,
      p_pet_id: petId,
      p_action: "tag.assigned",
      p_reason: null,
      p_before: before,
      p_after: after,
    });
    if (error) {
      return {
        result: error.code === "23505" ? "pet_has_tag" : "unavailable",
        label: null,
      };
    }
    const row = (Array.isArray(data) ? data[0] : data) as
      { outcome?: TagAssignResult; label?: string | null } | undefined;
    return {
      result: row?.outcome ?? "not_found",
      label: row?.label ?? null,
    };
  }

  const tags = store().tags;
  const tag = tags.find((candidate) => candidate.id === tagId);
  if (!tag) return { result: "not_found", label: null };

  const label = tag.label ?? null;
  if (tag.petId === petId) {
    return { result: tag.status === "active" ? "linked" : "inactive", label };
  }
  if (tag.petId !== null) return { result: "already_linked", label };
  if (tag.status === "issued") return { result: "not_verified", label };
  if (tag.status !== "active") return { result: "inactive", label };
  if (!store().pets.some((pet) => pet.id === petId && !pet.archivedAt)) {
    return { result: "pet_not_found", label };
  }
  if (
    tags.some(
      (candidate) =>
        candidate.petId === petId &&
        (candidate.status === "issued" || candidate.status === "active"),
    )
  ) {
    return { result: "pet_has_tag", label };
  }

  tag.petId = petId;
  try {
    await recordAudit({
      actor,
      action: "tag.assigned",
      entityTable: "nfc_tags",
      entityId: tag.id,
      changes: [
        { field: "petId", before: null, after: petId },
        { field: "label", before: label, after: label },
      ],
    });
  } catch (error) {
    tag.petId = null;
    throw error;
  }

  return { result: "linked", label };
}
