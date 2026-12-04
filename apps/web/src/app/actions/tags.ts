"use server";

import { revalidatePath } from "next/cache";
import {
  findTagByTokenHash,
  getActiveTagForPet,
  getOwner,
  getPet,
  getTag,
  listPetsPage,
} from "@/lib/data/repository";
import {
  assignTagToPet,
  renameTagLabel,
  replaceTagWithStock,
  restoreRemovedTag,
  deactivateTag as deactivateTagRecord,
  markTagVerified,
  replaceTag as replaceTagRecord,
} from "@/lib/data/writes";
import { hashTagToken } from "@/lib/tags/token";
import { issueStockTagForActor, issueTagForActor } from "@/lib/tags/issue";
import { actorFrom } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import {
  can,
  generateTagToken,
  formatTagPayload,
  parseTagLabel,
  parseTagPayload,
  toTagPayload,
  PARSE_FAILURE_MESSAGES,
  SUGGESTION_LIMIT,
} from "@identipet/domain";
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
  /** The printed label as stored, normalised, when one was given. */
  label?: string | null;
  /** The pet a tag was just linked to, when the action linked one. */
  petId?: string;
  petName?: string;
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
async function liveTagFor(petId: string): Promise<NfcTag | null> {
  return getActiveTagForPet(petId);
}

export async function issueTag(petId: string): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  /*
    The work lives in `lib/tags/issue.ts`, shared with the device route.

    It cannot live here: every export of a `"use server"` module is callable
    from the browser with arguments of the browser's choosing, so a function
    taking a resolved actor would let anybody issue a tag as anybody. The guard
    above is what this file contributes.
  */
  const outcome = await issueTagForActor(actorFrom(await getExplicitViewer()), petId);

  if (!outcome.ok) return { status: "error", message: outcome.message };

  return {
    status: "success",
    message: outcome.message,
    payload: outcome.payload,
    tagId: outcome.tagId,
    label: outcome.label ?? null,
  };
}

/**
 * Number a blank tag as STOCK, straight from the scan screen.
 *
 * Nothing is asked for: the ID is generated and returned with the payload to
 * write. The tag belongs to no animal until somebody links it from that
 * animal's record.
 */
export async function issueStockTag(): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  const outcome = await issueStockTagForActor(actorFrom(await getExplicitViewer()));
  if (!outcome.ok) return { status: "error", message: outcome.message };

  return {
    status: "success",
    message: outcome.message,
    payload: outcome.payload,
    tagId: outcome.tagId,
    label: outcome.label ?? null,
  };
}

const LINK_MESSAGES: Record<string, string> = {
  not_found: "No tag has that ID. Check the number printed on the tag.",
  already_linked: "That tag is already linked to another pet.",
  not_verified:
    "That tag has not been scanned back yet, so it may never have been written. Scan it once on the Scan page, then link it.",
  inactive: "That tag has been replaced or deactivated and cannot be linked.",
  pet_not_found: "That pet record could not be found.",
  pet_has_tag: "This pet already has a live tag. Replace or deactivate it first.",
};

/**
 * Link a stock tag to this pet, by the ID printed on it.
 *
 * Both arguments are untrusted: this is a public endpoint whatever the form
 * allowed. The ID is normalised by the same rule the database's format check
 * enforces, so `cdo-000001` and `CDO-000001` are one tag.
 */
export async function linkTagToPet(petId: unknown, rawId: unknown): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  if (typeof petId !== "string" || petId.length === 0) {
    return { status: "error", message: LINK_MESSAGES.pet_not_found! };
  }

  const parsed = parseTagLabel(rawId);
  if (!parsed.ok) return { status: "error", message: parsed.message };
  if (!parsed.label) {
    return {
      status: "error",
      message: "Enter the ID printed on the tag, for example CDO-000001.",
    };
  }

  const result = await assignTagToPet(parsed.label, petId, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.assigned",
    changes: [
      { field: "petId", before: null, after: petId },
      { field: "label", before: parsed.label, after: parsed.label },
    ],
  });

  if (result !== "linked") {
    return { status: "error", message: LINK_MESSAGES[result] ?? LINK_MESSAGES.not_found! };
  }

  revalidatePath(`/pets/${petId}`);
  return { status: "success", message: `Tag ${parsed.label} linked.`, label: parsed.label };
}

/**
 * Confirm a stock tag was really written, from a real read of it.
 *
 * Called by the scan screen with the payload it just read off the chip, so
 * `active` still means written AND read back. Never from a typed code: typing
 * the code proves somebody has it, not that a tag carries it.
 *
 * `intended` is the registered pet chosen while writing, if any. It is linked
 * here, after the confirmation, and ONLY when it names the tag actually read —
 * a choice made for one tag can never land on another one scanned by mistake.
 * The link is the same audited write as linking from a pet's record, so the
 * database still refuses a pet that is missing, archived or already tagged.
 */
export async function confirmScannedStockTag(
  payload: unknown,
  intended?: unknown,
): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  if (typeof payload !== "string") {
    return { status: "error", message: "That tag could not be read." };
  }
  const parsed = parseTagPayload(toTagPayload(payload));
  if (!parsed.ok) return { status: "error", message: PARSE_FAILURE_MESSAGES[parsed.reason] };

  const tag = await findTagByTokenHash(hashTagToken(parsed.token));
  if (!tag || tag.petId !== null) {
    return { status: "error", message: "That is not an unlinked tag." };
  }

  const alreadyConfirmed = tag.status === "active";
  if (!alreadyConfirmed) {
    if (tag.status !== "issued") {
      return { status: "error", message: "That tag has been replaced or deactivated." };
    }
    const verified = await markTagVerified(tag.id, {
      actor: actorFrom(await getExplicitViewer()),
      action: "tag.verified",
      changes: [{ field: "status", before: "issued", after: "active" }],
    });
    if (!verified.ok) {
      return { status: "error", message: "That tag could not be confirmed. Scan it again." };
    }
  }

  const confirmed = alreadyConfirmed ? "This tag is confirmed." : "Written and confirmed.";
  const petId = intendedPetFor(intended, tag.id);
  if (!petId || !tag.label) {
    return { status: "success", message: confirmed, label: tag.label };
  }

  const pet = await getPet(petId);
  const linked = await assignTagToPet(tag.label, petId, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.assigned",
    changes: [
      { field: "petId", before: null, after: petId },
      { field: "label", before: tag.label, after: tag.label },
    ],
  });
  if (linked !== "linked") {
    return {
      status: "error",
      message: `${confirmed} Not linked to ${pet?.name ?? "that pet"}: ${
        LINK_MESSAGES[linked] ?? LINK_MESSAGES.not_found!
      }`,
      label: tag.label,
    };
  }

  revalidatePath(`/pets/${petId}`);
  revalidatePath("/tags");
  const name = pet?.name ?? "the pet";
  return {
    status: "success",
    message: alreadyConfirmed
      ? `Tag linked to ${name}.`
      : `Written, confirmed and linked to ${name}.`,
    label: tag.label,
    petId,
    petName: pet?.name,
  };
}

/** The pet chosen for exactly this tag, or null. Untrusted, like every argument. */
function intendedPetFor(intended: unknown, tagId: string): string | null {
  if (typeof intended !== "object" || intended === null) return null;
  const { tagId: forTag, petId } = intended as Record<string, unknown>;
  return forTag === tagId && typeof petId === "string" && petId.length > 0 ? petId : null;
}

const RENAME_MESSAGES: Record<string, string> = {
  taken: "Another tag already has that ID. Choose a different one.",
  not_found: "That tag could not be found.",
  inactive: "That tag has been replaced or deactivated, so its ID cannot be changed.",
};

/**
 * Change a tag's ID by hand.
 *
 * For a collar that arrived pre-printed with another number, or a desk that
 * numbers its own stock. The ID is only useful if it is the one on the
 * plastic. The chip is not touched — the ID was never written to it — so a
 * rename needs no rewrite and no fresh read-back.
 *
 * Both arguments are untrusted, as for every Server Action. The new ID is
 * normalised by the same rule the database's format check enforces.
 */
export async function renameTag(tagId: unknown, rawLabel: unknown): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  if (typeof tagId !== "string" || tagId.length === 0) {
    return { status: "error", message: RENAME_MESSAGES.not_found! };
  }

  const parsed = parseTagLabel(rawLabel);
  if (!parsed.ok) return { status: "error", message: parsed.message };
  if (!parsed.label) {
    return { status: "error", message: "Enter the new ID, for example CDO-000042." };
  }

  const tag = await getTag(tagId);
  if (!tag) return { status: "error", message: RENAME_MESSAGES.not_found! };

  const result = await renameTagLabel(tagId, parsed.label, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.label_changed",
    changes: [{ field: "label", before: tag.label, after: parsed.label }],
  });

  if (result === "unchanged") {
    return { status: "success", message: "The ID is unchanged.", label: parsed.label };
  }
  if (result !== "renamed") {
    return { status: "error", message: RENAME_MESSAGES[result] ?? RENAME_MESSAGES.not_found! };
  }

  revalidatePath("/tags");
  if (tag.petId) revalidatePath(`/pets/${tag.petId}`);
  return { status: "success", message: `ID changed to ${parsed.label}.`, label: parsed.label };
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

  const tag = await getTag(tagId);
  if (!tag) return { status: "error", message: "That tag could not be found." };

  if (tag.status !== "issued") {
    return { status: "error", message: "Only a newly issued tag can be verified." };
  }

  /*
    Parsed here, not trimmed here.

    What arrives is whatever the reader produced — a bare token, a full
    `identipet:v1:` payload, in whatever case the scanner chose. The browser
    used to strip the prefix with its own regex before calling this, which
    worked and was the wrong place for it: every export of a `"use server"`
    module is a public endpoint, and `schemas.ts` states the rule this file has
    to follow — never assume a value reached the action through your form.

    It also produced the wrong sentence. A malformed payload is not "a
    different tag"; it is a tag that could not be read, and telling somebody
    holding the right collar that they have the wrong one sends them looking
    for a second tag that does not exist. The parser already has a named reason
    for every way a payload can be wrong, so it says which.
  */
  const parsed = parseTagPayload(toTagPayload(scannedToken));

  if (!parsed.ok) {
    return { status: "error", message: PARSE_FAILURE_MESSAGES[parsed.reason] };
  }

  if (hashTagToken(parsed.token) !== tag.tokenHash) {
    return {
      status: "error",
      message: "That is a different tag. Scan the one you just wrote.",
    };
  }

  const verified = await markTagVerified(tagId, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.verified",
    changes: [{ field: "status", before: "issued", after: "active" }],
  });
  if (!verified.ok) {
    // The status check above is not a lock. Another request may have replaced
    // or revoked this tag in between, and the update's own WHERE is what makes
    // "only an issued tag" true rather than merely checked.
    return { status: "error", message: "Only a newly issued tag can be verified." };
  }

  if (tag.petId) revalidatePath(`/pets/${tag.petId}`);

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

  const old = await getTag(tagId);
  if (!old) return { status: "error", message: "That tag could not be found." };
  if (old.status === "replaced" || old.status === "revoked") {
    return { status: "error", message: "That tag is already inactive." };
  }

  const token = generateTagToken();

  /*
    Retiring the old tag and issuing its replacement is ONE operation. The
    order matters as much as the atomicity: the partial unique index allows one
    live tag per animal, so inserting first would violate it, and retiring
    without inserting would leave an animal with no tag and no record of why.
  */
  const replaced = await replaceTagRecord(tagId, hashTagToken(token), trimmed, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.replaced",
    reason: trimmed,
    changes: [
      { field: "status", before: old.status, after: "replaced" },
      // PostgreSQL generates the replacement id inside this same transaction;
      // the audit describes the meaningful state change without duplicating
      // that generated value outside the write boundary.
      { field: "replacement", before: null, after: "issued" },
    ],
  });
  if (!replaced.ok) {
    if (replaced.reason === "not_found") {
      return { status: "error", message: "That tag could not be found." };
    }
    return { status: "error", message: "That tag is already inactive." };
  }
  const replacement = replaced.value;

  if (old.petId) revalidatePath(`/pets/${old.petId}`);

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

  const deactivated = await deactivateTagRecord(tagId, trimmed, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.deactivated",
    reason: trimmed,
    changes: [{ field: "status", before: "active", after: "revoked" }],
  });
  if (!deactivated.ok) {
    if (deactivated.reason === "not_found") {
      return { status: "error", message: "That tag could not be found." };
    }
    return { status: "error", message: "That tag is already inactive." };
  }
  const tag = deactivated.value;

  if (tag.petId) revalidatePath(`/pets/${tag.petId}`);
  // A stock tag leaves Tag storage when it is deactivated.
  revalidatePath("/tags");

  return {
    status: "success",
    message: "Tag deactivated. Scanning it will now report it as inactive.",
  };
}

const REPLACE_FROM_STORAGE_MESSAGES: Record<string, string> = {
  not_found: "That tag could not be found.",
  old_inactive: "That tag is already inactive.",
  stock_not_found: "No tag has that ID. Check the number printed on the tag.",
  same_tag: "That is this pet's current tag. Choose a different tag from storage.",
  already_linked: "That tag is already linked to another pet.",
  not_verified:
    "That tag has not been scanned back yet, so it may never have been written. Scan it once on the Scan page first.",
  stock_inactive: "That tag has been replaced or deactivated and cannot be used.",
};

/**
 * Replace a pet's tag with one from Tag storage.
 *
 * The current tag is retired — never returned to storage, so a collar taken off
 * one animal cannot quietly end up on another — and the storage tag takes its
 * place, pointing back at it, in one transaction. The replacement must have
 * been scanned back, for the same reason linking requires it.
 *
 * Every argument is untrusted. The reason rule is the one replacing has always
 * had: at least ten characters, because a missing collar is the event somebody
 * will come looking for.
 */
export async function replaceTagFromStorage(
  tagId: unknown,
  rawId: unknown,
  reason: unknown,
): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  if (typeof tagId !== "string" || tagId.length === 0) {
    return { status: "error", message: REPLACE_FROM_STORAGE_MESSAGES.not_found! };
  }

  const trimmed = typeof reason === "string" ? reason.trim() : "";
  if (trimmed.length < 10) {
    return {
      status: "error",
      message: "Explain why the tag is being replaced, in at least 10 characters.",
    };
  }

  const parsed = parseTagLabel(rawId);
  if (!parsed.ok) return { status: "error", message: parsed.message };
  if (!parsed.label) {
    return {
      status: "error",
      message: "Choose the replacement tag from storage, or type its ID.",
    };
  }

  const old = await getTag(tagId);
  if (!old) return { status: "error", message: REPLACE_FROM_STORAGE_MESSAGES.not_found! };

  const result = await replaceTagWithStock(tagId, parsed.label, trimmed, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.replaced",
    reason: trimmed,
    changes: [
      { field: "status", before: old.status, after: "replaced" },
      { field: "replacement", before: null, after: parsed.label },
    ],
  });

  if (result !== "replaced") {
    return {
      status: "error",
      message: REPLACE_FROM_STORAGE_MESSAGES[result] ?? REPLACE_FROM_STORAGE_MESSAGES.not_found!,
    };
  }

  if (old.petId) revalidatePath(`/pets/${old.petId}`);
  revalidatePath("/tags");
  return {
    status: "success",
    message: `Tag replaced with ${parsed.label}.`,
    label: parsed.label,
  };
}

/**
 * Take a tag out of Tag storage, with or without a reason.
 *
 * A deactivation, not a delete: the brief rules out hard deletion, and a tag
 * whose code may still be on a chip in a drawer has to stay explainable. The
 * reason is optional here — staff asked — but the record never goes without
 * one: `nfc_tags_revocation_has_reason` refuses that in the database, and a
 * blank would read as a gap in the trail. So an empty reason is recorded as
 * exactly that, "no reason given", and a typed one keeps its words.
 *
 * Only for stock. A tag on an animal is deactivated from the animal's record,
 * where the ten-character reason still applies, because removing a live collar
 * is the event somebody will come looking for.
 */
export async function removeStockTag(tagId: unknown, reason: unknown): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  if (typeof tagId !== "string" || tagId.length === 0) {
    return { status: "error", message: "That tag could not be found." };
  }

  const tag = await getTag(tagId);
  if (!tag) return { status: "error", message: "That tag could not be found." };
  if (tag.petId !== null) {
    return {
      status: "error",
      message: "That tag is linked to a pet. Deactivate it from the pet's record instead.",
    };
  }

  /*
    No reason is stored as NULL, not as a sentence saying there was none.

    This used to write "Removed from tag storage; no reason given." because the
    database refused a deactivated tag without one. Migration 041 dropped that
    constraint, so the absence can now be recorded as an absence — which is
    what a reader of the trail can actually distinguish from a clerk who typed
    the words.
  */
  const typed = typeof reason === "string" ? reason.trim() : "";
  const recorded = typed ? `Removed from tag storage: ${typed}` : null;

  const deactivated = await deactivateTagRecord(tagId, recorded, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.deactivated",
    reason: recorded,
    changes: [{ field: "status", before: tag.status, after: "revoked" }],
  });
  if (!deactivated.ok) {
    if (deactivated.reason === "not_found") {
      return { status: "error", message: "That tag could not be found." };
    }
    return { status: "error", message: "That tag is already inactive." };
  }

  revalidatePath("/tags");
  return { status: "success", message: "Tag removed from storage." };
}

const RESTORE_MESSAGES: Record<string, string> = {
  not_found: "That tag could not be found.",
  linked: "That tag was on a pet, so it is history rather than stock and cannot be restored.",
  not_removed: "That tag is already in storage.",
  released: "That reservation was retired after its number was released.",
};

/**
 * Put a tag removed from storage back into it — recycling it.
 *
 * An audited correction of a removal, not a new tag: the ID and the code on the
 * chip are the ones it had, so nothing needs writing again. A tag that had been
 * read back returns ready to link; one that never was returns needing a scan.
 *
 * Only for a tag that was never on a pet. A collar retired from an animal is
 * part of that animal's history, and bringing it back would make a replaced or
 * deactivated collar answer scans again.
 */
export async function restoreStockTag(tagId: unknown): Promise<TagActionResult> {
  const refused = await guard();
  if (refused) return refused;

  if (typeof tagId !== "string" || tagId.length === 0) {
    return { status: "error", message: RESTORE_MESSAGES.not_found! };
  }

  const tag = await getTag(tagId);
  if (!tag) return { status: "error", message: RESTORE_MESSAGES.not_found! };

  const result = await restoreRemovedTag(tagId, {
    actor: actorFrom(await getExplicitViewer()),
    action: "tag.restored",
    reason: "Restored to tag storage.",
    changes: [{ field: "status", before: tag.status, after: tag.verifiedAt ? "active" : "issued" }],
  });
  if (result !== "restored") {
    return { status: "error", message: RESTORE_MESSAGES[result] ?? RESTORE_MESSAGES.not_found! };
  }

  revalidatePath("/tags");
  return {
    status: "success",
    message: `${tag.label ?? "The tag"} is back in storage.`,
    label: tag.label,
  };
}

/** A pet a blank tag could be assigned to, with the one fact that blocks it. */
export interface TaggablePet {
  id: string;
  name: string;
  species: string;
  ownerName: string;
  /** A pet may not hold two live tags. Reported so the list can say why. */
  hasLiveTag: boolean;
}

/**
 * Pets matching a search, for assigning a freshly scanned blank tag.
 *
 * Behind the same `manage_tags` guard as issuing, and deliberately so. This is
 * a search over the register that returns owner names, reachable from the scan
 * screen — which field personnel can open. Without the guard it would be a way
 * to browse households from a screen whose whole design assumes you are
 * holding an animal's collar.
 *
 * Capped at ten, typed or not. An empty query lists the ten most recent,
 * so the list can drop down before anything is typed; returning the whole
 * register to a bare request would make this an export by another name.
 */
export async function searchPetsForTagging(query: unknown): Promise<TaggablePet[]> {
  const refused = await guard();
  if (refused) return [];

  const trimmed = typeof query === "string" ? query.trim().slice(0, 80) : "";
  const page = await listPetsPage(trimmed ? { search: trimmed } : {}, {
    page: 1,
    pageSize: SUGGESTION_LIMIT,
    order: trimmed ? "name" : "recent",
  });
  const pets = page.rows;

  return Promise.all(
    pets.map(async (pet) => {
      const owner = await getOwner(pet.ownerId);
      return {
        id: pet.id,
        name: pet.name,
        species: pet.species,
        ownerName: owner?.fullName ?? "Unknown owner",
        hasLiveTag: Boolean(await liveTagFor(pet.id)),
      };
    }),
  );
}
