import { getTag } from "@/lib/data/repository";
import {
  deactivateTag,
  markTagVerified,
  releaseUnwrittenTagNumber,
  replaceTag,
  replaceTagWithStock,
  restoreRemovedTag,
} from "@/lib/data/writes";
import { actorFrom } from "@/lib/audit/record";
import { hashTagToken } from "@/lib/tags/token";
import { rejectCrossSiteMutation } from "@/lib/http/csrf";
import { getApiViewer } from "@/lib/session/viewer";
import {
  can,
  formatTagPayload,
  generateTagToken,
  parseTagLabel,
  parseTagPayload,
  toTagPayload,
  PARSE_FAILURE_MESSAGES,
} from "@identipet/domain";
import type { NextRequest } from "next/server";

/**
 * POST /api/tags/:id/action — the console's tag maintenance, for the field app.
 *
 * One route rather than six near-identical files, because all six share their
 * guard and their subject; the action is named in the body.
 *
 *   * `replace` retires this tag and mints a new code for the same animal. The
 *     payload comes back ONCE, to be written to the new collar and then
 *     verified, exactly like a fresh tag.
 *   * `replace_from_storage` retires it and puts a tag the office already
 *     numbered and wrote in its place, by printed ID. Nothing to write.
 *   * `deactivate` retires it with no replacement. Scanning it then reports the
 *     tag as inactive rather than as unknown, which is the difference between
 *     "this collar was retired" and "this collar is not ours".
 *   * `remove` takes a STOCK tag out of storage. Separate from deactivating a
 *     collar on an animal, and with the console's own softer rule: the reason
 *     is optional there, and an absent one is recorded as absent.
 *   * `restore` puts a tag removed from storage back into it.
 *   * `release_unwritten` retires this user's unwritten stock reservation and frees its number.
 *   * `verify` is the read-back after writing: the scanned payload must hash to
 *     this tag's stored digest, and only then does it become active.
 *
 * Replacing and deactivating a live collar both need a reason of at least ten
 * characters: a collar that stops working is the event somebody comes looking
 * for, and "no reason given" is not an answer a register should be able to
 * give. Removing a numbered blank from a drawer is not that event, which is
 * why its reason is optional.
 */

export const dynamic = "force-dynamic";

const MIN_REASON = 10;

const REPLACE_FROM_STORAGE_MESSAGES: Record<string, string> = {
  not_found: "That tag could not be found.",
  old_inactive: "That tag is already inactive.",
  stock_not_found: "No tag has that ID. Check the number printed on the tag.",
  same_tag: "That is this pet's current tag. Choose a different tag from storage.",
  already_linked: "That tag is already linked to another pet.",
  not_verified:
    "That tag has not been scanned back yet, so it may never have been written. Scan it once first.",
  stock_inactive: "That tag has been replaced or deactivated and cannot be used.",
};

const RESTORE_MESSAGES: Record<string, string> = {
  not_found: "That tag could not be found.",
  linked: "That tag was on a pet, so it is history rather than stock and cannot be restored.",
  not_removed: "That tag is already in storage.",
  released: "That reservation was retired after its number was released.",
};

const ACTIONS = [
  "replace",
  "replace_from_storage",
  "deactivate",
  "remove",
  "release_unwritten",
  "restore",
  "verify",
] as const;

type Action = (typeof ACTIONS)[number];

const refusal = (message: string, status = 422, error = "refused") =>
  Response.json({ error, message }, { status });

const notFound = () =>
  Response.json({ error: "not_found", message: "That tag could not be found." }, { status: 404 });

const ok = (body: Record<string, unknown>, status = 200) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store, private" } });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const csrfRefusal = rejectCrossSiteMutation(request.headers);
  if (csrfRefusal) return csrfRefusal;

  const viewer = await getApiViewer(request);
  if (!viewer || !viewer.active) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!can(viewer, "manage_tags")) {
    return Response.json(
      { error: "forbidden", message: "You do not have permission to manage collar tags." },
      { status: 403 },
    );
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json(
      { error: "invalid_json", message: "Request body must be JSON." },
      { status: 400 },
    );
  }

  const action = typeof body.action === "string" ? (body.action as Action) : ("" as Action);
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";

  if (!ACTIONS.includes(action)) {
    return Response.json(
      { error: "invalid", message: "Say what should be done with the tag." },
      { status: 400 },
    );
  }

  const needsReason =
    action === "replace" || action === "replace_from_storage" || action === "deactivate";

  if (needsReason && reason.length < MIN_REASON) {
    return Response.json(
      {
        error: "invalid",
        message: `Explain why, in at least ${MIN_REASON} characters — a retired collar is something somebody will ask about.`,
      },
      { status: 400 },
    );
  }

  const { id } = await context.params;
  const tag = await getTag(id);
  if (!tag) return notFound();

  const actor = actorFrom(viewer);

  if (action === "release_unwritten") {
    try {
      if (await releaseUnwrittenTagNumber(id, actor)) {
        return ok({ message: "Unused tag number released." });
      }
    } catch {
      return refusal("Could not release the unused tag number. Try again.", 503);
    }
    return refusal("This tag is not an eligible unwritten reservation.");
  }

  if (action === "restore") {
    const result = await restoreRemovedTag(id, {
      actor,
      action: "tag.restored",
      reason: "Restored to tag storage.",
      changes: [
        { field: "status", before: tag.status, after: tag.verifiedAt ? "active" : "issued" },
      ],
    });

    if (result !== "restored") {
      return refusal(RESTORE_MESSAGES[result] ?? RESTORE_MESSAGES.not_found!, 422, result);
    }

    return ok({ message: `${tag.label ?? "The tag"} is back in storage.` });
  }

  if (action === "verify") {
    if (tag.status !== "issued") {
      return refusal("Only a newly issued tag can be verified.");
    }

    /*
      Parsed, not trimmed. What arrives is whatever the reader produced — a
      bare token or a full payload, in whatever case. A malformed one is a tag
      that could not be read, not "a different tag": telling somebody holding
      the right collar that they have the wrong one sends them looking for a
      second tag that does not exist.
    */
    const parsed = parseTagPayload(
      toTagPayload(typeof body.payload === "string" ? body.payload : ""),
    );
    if (!parsed.ok) return refusal(PARSE_FAILURE_MESSAGES[parsed.reason], 400, "unreadable");

    if (hashTagToken(parsed.token) !== tag.tokenHash) {
      return refusal("That is a different tag. Scan the one you just wrote.");
    }

    const verified = await markTagVerified(id, {
      actor,
      action: "tag.verified",
      changes: [{ field: "status", before: "issued", after: "active" }],
    });

    // The status check above is not a lock. The update's own WHERE is what
    // makes "only an issued tag" true rather than merely checked.
    if (!verified.ok) return refusal("Only a newly issued tag can be verified.");

    return ok({ message: "Tag verified and active." });
  }

  if (action === "remove") {
    if (tag.petId !== null) {
      return refusal("That tag is linked to a pet. Deactivate it from the pet's record instead.");
    }

    /*
      No reason is recorded as NULL, not as a sentence saying there was none —
      which is what a reader of the trail can actually tell apart from a clerk
      who typed the words.
    */
    const recorded = reason ? `Removed from tag storage: ${reason}` : null;
    const removed = await deactivateTag(id, recorded, {
      actor,
      action: "tag.deactivated",
      reason: recorded,
      changes: [{ field: "status", before: tag.status, after: "revoked" }],
    });

    if (!removed.ok) {
      return removed.reason === "not_found" ? notFound() : refusal("That tag is already inactive.");
    }

    return ok({ message: "Tag removed from storage." });
  }

  if (tag.status === "replaced" || tag.status === "revoked") {
    return refusal("That tag is already inactive.", 422, "inactive");
  }

  if (action === "deactivate") {
    const result = await deactivateTag(id, reason, {
      actor,
      action: "tag.deactivated",
      reason,
      changes: [{ field: "status", before: tag.status, after: "revoked" }],
    });

    if (!result.ok) {
      return result.reason === "not_found" ? notFound() : refusal("That tag is already inactive.");
    }

    return ok({ message: "Tag deactivated. Scanning it will now report it as inactive." });
  }

  if (action === "replace_from_storage") {
    const label = parseTagLabel(body.storageId);
    if (!label.ok) {
      return Response.json({ error: "invalid", message: label.message }, { status: 400 });
    }
    if (!label.label) {
      return Response.json(
        { error: "invalid", message: "Type the ID printed on the replacement tag." },
        { status: 400 },
      );
    }

    const result = await replaceTagWithStock(id, label.label, reason, {
      actor,
      action: "tag.replaced",
      reason,
      changes: [
        { field: "status", before: tag.status, after: "replaced" },
        { field: "replacement", before: null, after: label.label },
      ],
    });

    if (result !== "replaced") {
      return refusal(
        REPLACE_FROM_STORAGE_MESSAGES[result] ?? REPLACE_FROM_STORAGE_MESSAGES.not_found!,
        422,
        result,
      );
    }

    return ok({ message: `Tag replaced with ${label.label}.` });
  }

  /*
    Replace with a fresh code. The token is minted here and returned once: it
    exists in this response and, after the write, on the collar — nowhere else.
    Only its digest reaches storage.
  */
  const token = generateTagToken();
  const replaced = await replaceTag(id, hashTagToken(token), reason, {
    actor,
    action: "tag.replaced",
    reason,
    changes: [
      { field: "status", before: tag.status, after: "replaced" },
      { field: "replacement", before: null, after: "issued" },
    ],
  });

  if (!replaced.ok) {
    return replaced.reason === "not_found" ? notFound() : refusal("That tag is already inactive.");
  }

  return ok(
    {
      message: "Replacement issued. Write it to the new collar, then confirm it.",
      tagId: replaced.value.id,
      label: replaced.value.label ?? null,
      payload: formatTagPayload(token),
    },
    201,
  );
}
