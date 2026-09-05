"use server";

import { revalidatePath } from "next/cache";
import { getActiveTagForPet, getOwner, getTag, listPets } from "@/lib/data/repository";
import {
  deactivateTag as deactivateTagRecord,
  markTagVerified,
  replaceTag as replaceTagRecord,
} from "@/lib/data/writes";
import { hashTagToken } from "@/lib/tags/token";
import { issueTagForActor } from "@/lib/tags/issue";
import { actorFrom, record as recordAudit } from "@/lib/audit/record";
import { getExplicitViewer } from "@/lib/session/viewer";
import {
  can,
  generateTagToken,
  formatTagPayload,
  parseTagPayload,
  toTagPayload,
  PARSE_FAILURE_MESSAGES,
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

  const verified = await markTagVerified(tagId);
  if (!verified.ok) {
    // The status check above is not a lock. Another request may have replaced
    // or revoked this tag in between, and the update's own WHERE is what makes
    // "only an issued tag" true rather than merely checked.
    return { status: "error", message: "Only a newly issued tag can be verified." };
  }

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
  const replaced = await replaceTagRecord(tagId, hashTagToken(token), trimmed);
  if (!replaced.ok) {
    if (replaced.reason === "not_found") {
      return { status: "error", message: "That tag could not be found." };
    }
    return { status: "error", message: "That tag is already inactive." };
  }
  const replacement = replaced.value;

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

  const deactivated = await deactivateTagRecord(tagId, trimmed);
  if (!deactivated.ok) {
    if (deactivated.reason === "not_found") {
      return { status: "error", message: "That tag could not be found." };
    }
    return { status: "error", message: "That tag is already inactive." };
  }
  const tag = deactivated.value;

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
 * Capped, and empty for an empty query. Returning the whole register to a bare
 * request would make this an export by another name.
 */
export async function searchPetsForTagging(query: string): Promise<TaggablePet[]> {
  const refused = await guard();
  if (refused) return [];

  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const pets = (await listPets({ search: trimmed })).slice(0, 8);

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
