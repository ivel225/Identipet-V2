import "server-only";

import { revalidatePath } from "next/cache";
import { getActiveTagForPet, getPet } from "@/lib/data/repository";
import { issueTag as issueTagRecord } from "@/lib/data/writes";
import { hashTagToken } from "@/lib/tags/token";
import { record as recordAudit, type AuditActor } from "@/lib/audit/record";
import { formatTagPayload, generateTagToken } from "@identipet/domain";

/**
 * Issuing a tag, once, for both callers.
 *
 * The browser reaches this through a Server Action; the field app reaches it
 * through `POST /api/tags/issue`, because a phone cannot invoke a Server
 * Action. Two entry points, one implementation — the alternative is two copies
 * of the rule about live tags, two audit writes that can differ, and two
 * places to forget that the plaintext is never stored.
 *
 * ## Why this is not exported from the actions file
 *
 * It takes an already-resolved actor. Every export of a `"use server"` module
 * is callable from the browser with whatever arguments the browser chooses, so
 * a viewer-shaped parameter there would let anybody issue a tag as anybody.
 * The rule this file depends on is that its callers resolve the actor
 * themselves and check `manage_tags` BEFORE calling in.
 */

export interface IssueOutcome {
  ok: boolean;
  message: string;
  /** Plaintext to write to the tag. Present only on success, never stored. */
  payload?: string;
  tagId?: string;
  petName?: string;
}

export async function issueTagForActor(
  actor: AuditActor | null,
  petId: string,
): Promise<IssueOutcome> {
  const pet = await getPet(petId);
  if (!pet || pet.archivedAt) {
    return { ok: false, message: "That pet record could not be found." };
  }

  /*
    Mirrors the partial unique index `nfc_tags_one_active_per_pet`. Checked
    here so the caller gets a sentence, and in the database so it is true even
    when two devices try it at once.
  */
  if (await getActiveTagForPet(petId)) {
    return {
      ok: false,
      message: "This pet already has a live tag. Replace or deactivate it first.",
    };
  }

  const token = generateTagToken();

  // Only the digest reaches storage. The plaintext exists here, in the
  // response, and on the physical tag — nowhere else, ever.
  const issued = await issueTagRecord({ petId, tokenHash: hashTagToken(token) });
  if (!issued.ok) {
    return { ok: false, message: "That tag could not be issued. Try again." };
  }

  // The token itself is never logged — only that a tag was issued.
  await recordAudit({
    actor,
    action: "tag.issued",
    entityTable: "nfc_tags",
    entityId: issued.value.id,
    changes: [{ field: "status", before: null, after: "issued" }],
  });

  revalidatePath(`/pets/${petId}`);

  return {
    ok: true,
    message: "Tag issued. Write it to the collar, then verify by scanning it back.",
    payload: formatTagPayload(token),
    tagId: issued.value.id,
    petName: pet.name,
  };
}
