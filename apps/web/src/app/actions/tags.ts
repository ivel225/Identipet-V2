"use server";

import { revalidatePath } from "next/cache";
import { newId, store } from "@/lib/data/store";
import { hashTagToken } from "@/lib/tags/token";
import { actorFrom, record as recordAudit } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import { can, generateTagToken, formatTagPayload } from "@identipet/domain";
import type { NfcTag } from "@identipet/domain";

/**
 * Collar tag lifecycle: issue, verify, replace, deactivate.
 *
 * The token is generated HERE, on the server, and the plaintext is returned
 * exactly once — to the person about to write it to the tag. Only its SHA-256
 * is persisted. Two consequences worth stating plainly:
 *
 *   * A client cannot choose its own token, so it cannot pre-register a tag it
 *     controls.
 *   * If the plaintext is lost before the tag is written, it is unrecoverable.
 *     That is the intended trade: the alternative is storing something that
 *     lets whoever reads the database clone any collar in the pilot.
 *
 * A tag carries no owner, contact, address, medical detail or database id.
 * It is 128 bits of nothing, resolved server-side.
 */

export interface TagActionResult {
  status: "success" | "error";
  message: string;
  /**
   * The plaintext payload to write to the tag. Present ONLY on the response to
   * a successful issue, and never stored anywhere.
   */
  payload?: string;
  tagId?: string;
}

async function guard(): Promise<TagActionResult | null> {
  /*
    getExplicitViewer, not getViewer.

    A Server Action is a POST endpoint. getViewer() falls back to administrator
    when no cookie is set — harmless while rendering a page for someone who has
    just arrived, and not harmless on something that mutates. Two API routes
    were found serving the whole register to anonymous callers for exactly this
    reason; actions are the same shape with writes attached.

    A real browser always has the cookie by the time it can submit anything:
    proxy.ts mints it on the navigation that delivered the form.
  */
  const viewer = await getExplicitViewer();

  if (!viewer || !viewer.active) {
    return { status: "error", message: "Your session is not active. Sign in again." };
  }
  if (!can(viewer, "manage_tags")) {
    return { status: "error", message: "You do not have permission to manage collar tags." };
  }
  return null;
}

/** Live tags are the ones a pet may not have two of. */
function liveTagFor(petId: string): NfcTag | undefined {
  return store().tags.find(
    (t) => t.petId === petId && (t.status === "issued" || t.status === "active"),
  );
}

export async function issueTag(petId: string): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  const pet = store().pets.find((p) => p.id === petId && !p.archivedAt);
  if (!pet) return { status: "error", message: "That pet record could not be found." };

  // Mirrors the partial unique index nfc_tags_one_active_per_pet. Enforced
  // here so the UI gets a clear message, and in the database so it is true.
  if (liveTagFor(petId)) {
    return {
      status: "error",
      message: "This pet already has a live tag. Replace or deactivate it first.",
    };
  }

  const token = generateTagToken();

  const tag: NfcTag = {
    id: newId(),
    petId,
    tokenHash: hashTagToken(token),
    // Not `active` until it has been written AND read back. An unverified tag
    // is a token that may or may not exist on any physical hardware.
    status: "issued",
    issuedAt: new Date().toISOString(),
    verifiedAt: null,
    revokedAt: null,
    revokedReason: null,
    replacedTagId: null,
  };

  store().tags.push(tag);

  // NOTE: the token itself is never logged — only that a tag was issued.
  await recordAudit({
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.issued",
    entityTable: "nfc_tags",
    entityId: tag.id,
    changes: [{ field: "status", before: null, after: "issued" }],
  });

  revalidatePath(`/pets/${petId}`);

  return {
    status: "success",
    message: "Tag issued. Write it to the collar, then verify by scanning it back.",
    payload: formatTagPayload(token),
    tagId: tag.id,
  };
}

/**
 * Confirms a tag was actually written by checking a scanned-back payload.
 *
 * This is the step that makes `active` mean something. Without it, a tag could
 * be marked live having never touched hardware, and the first person to
 * discover otherwise would be a field officer holding a stray dog.
 */
export async function verifyTag(tagId: string, scannedToken: string): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  const tag = store().tags.find((t) => t.id === tagId);
  if (!tag) return { status: "error", message: "That tag could not be found." };

  if (tag.status !== "issued") {
    return { status: "error", message: "Only a newly issued tag can be verified." };
  }

  if (hashTagToken(scannedToken.trim().toLowerCase()) !== tag.tokenHash) {
    return {
      status: "error",
      message: "That is a different tag. Scan the one you just wrote.",
    };
  }

  tag.status = "active";
  tag.verifiedAt = new Date().toISOString();

  await recordAudit({
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.verified",
    entityTable: "nfc_tags",
    entityId: tag.id,
    changes: [{ field: "status", before: "issued", after: "active" }],
  });

  revalidatePath(`/pets/${tag.petId}`);

  return { status: "success", message: "Tag verified and active." };
}

export async function replaceTag(tagId: string, reason: string): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  const trimmed = reason.trim();
  if (trimmed.length < 10) {
    return {
      status: "error",
      message: "Explain why the tag is being replaced, in at least 10 characters.",
    };
  }

  const old = store().tags.find((t) => t.id === tagId);
  if (!old) return { status: "error", message: "That tag could not be found." };
  if (old.status === "replaced" || old.status === "revoked") {
    return { status: "error", message: "That tag is already inactive." };
  }

  const now = new Date().toISOString();
  const token = generateTagToken();

  // Retire the old one first, so the one-live-tag rule is never momentarily
  // violated even if the insert below were to fail.
  old.status = "replaced";
  old.revokedAt = now;
  old.revokedReason = trimmed;

  const replacement: NfcTag = {
    id: newId(),
    petId: old.petId,
    tokenHash: hashTagToken(token),
    status: "issued",
    issuedAt: now,
    verifiedAt: null,
    revokedAt: null,
    revokedReason: null,
    // Preserves the chain, so the history reads as a sequence rather than a
    // pile of unrelated tags.
    replacedTagId: old.id,
  };

  store().tags.push(replacement);

  await recordAudit({
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.replaced",
    entityTable: "nfc_tags",
    entityId: old.id,
    reason: trimmed,
    changes: [
      { field: "status", before: "active", after: "replaced" },
      { field: "replacedBy", before: null, after: replacement.id },
    ],
  });

  revalidatePath(`/pets/${old.petId}`);

  return {
    status: "success",
    message: "Replacement issued. Write it to the new collar, then verify.",
    payload: formatTagPayload(token),
    tagId: replacement.id,
  };
}

export async function deactivateTag(tagId: string, reason: string): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  const trimmed = reason.trim();
  if (trimmed.length < 10) {
    return {
      status: "error",
      message: "Explain why the tag is being deactivated, in at least 10 characters.",
    };
  }

  const tag = store().tags.find((t) => t.id === tagId);
  if (!tag) return { status: "error", message: "That tag could not be found." };
  if (tag.status === "replaced" || tag.status === "revoked") {
    return { status: "error", message: "That tag is already inactive." };
  }

  tag.status = "revoked";
  tag.revokedAt = new Date().toISOString();
  tag.revokedReason = trimmed;

  await recordAudit({
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.deactivated",
    entityTable: "nfc_tags",
    entityId: tag.id,
    reason: trimmed,
    changes: [{ field: "status", before: "active", after: "revoked" }],
  });

  revalidatePath(`/pets/${tag.petId}`);

  return {
    status: "success",
    message: "Tag deactivated. Scanning it will now report it as inactive.",
  };
}
