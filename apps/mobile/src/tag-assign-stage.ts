/**
 * Where the tag-writing screen is, and what its buttons may do.
 *
 * Kept out of `components/tag-assign.tsx` for the reason `theme-choice.ts` is
 * kept out of the component that uses it: everything here is a decision, and a
 * module that imports React Native cannot be loaded by a test at all — the
 * runtime's own source is Flow, and the transform stops at the first type
 * annotation. Logic that only lives beside a `View` is logic nothing can check.
 */

import type { ScanResolution } from "@identipet/domain";

/** A numbered blank tag: its printed ID, and the code to put on the chip. */
export interface IssuedTag {
  tagId: string;
  /** The ID printed on the plastic. Never written to the chip. */
  label: string | null;
  /** Shown once, stored only as a hash. Lost here means the tag is scrap. */
  payload: string;
  /** The animal chosen while writing, linked after the tag is scanned back. */
  petId: string | null;
  petClientOperationId?: string;
  petName: string | null;
  /**
   * Set when this tag was numbered on the phone with no signal (offline-tags.ts):
   * its ID is a proposal until it syncs, and confirming it is recorded on the
   * phone rather than sent.
   */
  offlineId?: string;
}

export type Stage =
  | { kind: "searching" }
  /**
   * A code is being issued, right now.
   *
   * The pet id is carried because without it this stage cannot say WHICH row
   * is in flight, and a spinner on every row is a different lie from no
   * spinner at all. Numbering a tag for stock carries `STOCK_ROW`, which is no
   * pet's id, so every row is refused while that is in flight too.
   */
  | { kind: "issuing"; petId: string }
  | { kind: "ready"; issued: IssuedTag }
  | { kind: "writing"; issued: IssuedTag }
  | { kind: "written"; issued: IssuedTag; locked: boolean; lockFailed?: boolean }
  /** Reading the chip back, which is what makes the tag active. */
  | { kind: "confirming"; issued: IssuedTag }
  | {
      kind: "confirmed";
      message: string;
      label: string | null;
      batch: boolean;
      linkPending: boolean;
    };

/** The row id used while numbering a tag that belongs to no animal yet. */
export const STOCK_ROW = "stock";

/**
 * Whether one pet's assign button is spinning, and whether it may be pressed.
 *
 * Two claims, and the second is the one that matters: while ANY code is being
 * issued, EVERY assign button is refused, because `Button` derives `disabled`
 * from `busy` and a row that stays pressable is a row that can be pressed
 * again.
 *
 * Issuing twice is not a duplicate request the register absorbs. Each call
 * mints a distinct payload, shown once and stored only as a SHA-256, and the
 * second `setStage` overwrites the first — so the first payload is gone while
 * its tag row is live, and that numbered tag can only be deactivated.
 */
export function assignControl(
  issuingPetId: string | null,
  petId: string,
): { busy: boolean; disabled: boolean } {
  return { busy: issuingPetId === petId, disabled: issuingPetId !== null };
}

/** Explain why an already-written tag was refused. */
export function occupiedTagReason(resolution: ScanResolution): string {
  if (resolution.result === "unknown" || resolution.result === "malformed") {
    return "This tag already holds data. It was left alone. Use a blank tag.";
  }
  if (resolution.result === "known") {
    return `This tag is already registered to ${resolution.pet.name}, so it was left alone. Use a blank tag.`;
  }
  if (resolution.result === "unassigned") {
    return `This tag${resolution.label ? ` (${resolution.label})` : ""} is already in IdentiPet tag storage, so it was left alone. Use a blank tag.`;
  }
  if (resolution.result === "inactive") {
    return "This tag is an inactive IdentiPet tag, so it was left alone. Use a blank tag.";
  }
  return "This tag already belongs to IdentiPet or could not be checked, so it was left alone.";
}

/** Whether the Tag ID input differs from the tag's current saved label. */
export function idNeedsSave(draft: string, currentLabel: string | null): boolean {
  const trimmed = draft.trim();
  return trimmed !== "" && trimmed.toUpperCase() !== (currentLabel ?? "").toUpperCase();
}

/**
 * What to say when the typed Tag ID could not be saved (taken, invalid, …).
 *
 * Nothing was written to the chip at that point, and the tag still holds the ID
 * the register reserved for it, so the field goes back to that ID and the
 * message says so — one more press of the same button then writes it. Leaving
 * the refused ID in the field made every retry fail the same way, while the
 * person held a tag to a phone that was not listening.
 */
export function idRefusedNote(
  refusal: string,
  typed: string,
  kept: string | null,
  buttonLabel: string,
): string {
  const reason = refusal.trim().replace(/\.$/, "");
  const head = `${typed.trim()} was not used: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}. Nothing was written to the tag.`;
  return kept
    ? `${head} The Tag ID is back to ${kept} — tap "${buttonLabel}" to use it, or type a different unused ID.`
    : `${head} Type a different unused ID and tap "${buttonLabel}" again.`;
}

/**
 * What reserving a Tag ID should do with the answer it got.
 *
 * Offline numbering is the fallback for EVERY way of not reaching the
 * register, not only the one `postJson` labels "offline": a request that
 * throws, a weak signal that times out, a captive portal or a server that is
 * down (408, 429, 5xx, 511) all leave the person at the collar with no Tag ID
 * otherwise. Only an answer the register itself means (400, 401, 403, 409,
 * 422) is shown as a refusal.
 *
 * A tag that already holds unknown data is never rewritten without a
 * connection: IdentiPet must check it first, so it waits for a signal.
 */
export type ReserveAnswer =
  | { kind: "issued" }
  | { kind: "offline" }
  | { kind: "threw" }
  | { kind: "refused"; status?: number };

export type ReserveRoute = "use_issued" | "number_offline" | "needs_connection" | "refused";

/** Statuses that mean the register could not be reached, not that it said no. */
export function unreachableStatus(status: number | undefined): boolean {
  if (status === undefined) return false;
  return status === 408 || status === 429 || status === 511 || (status >= 500 && status <= 599);
}

export function reserveRoute(answer: ReserveAnswer, rewriting: boolean): ReserveRoute {
  if (answer.kind === "issued") return "use_issued";
  const unreachable =
    answer.kind === "offline" ||
    answer.kind === "threw" ||
    (answer.kind === "refused" && unreachableStatus(answer.status));
  if (!unreachable) return "refused";
  return rewriting ? "needs_connection" : "number_offline";
}

/**
 * The link to queue for a tag numbered and read back offline, or null for a tag
 * going into storage. The link waits for the numbering to register and uses the
 * ID it ends up with (tag-links.ts), so a renumbered tag still lands on the pet.
 */
export function offlineLinkFor(issued: IssuedTag) {
  if (!issued.offlineId || !issued.label) return null;
  const details = {
    ...(issued.petName ? { petName: issued.petName } : {}),
    label: issued.label,
    offlineTagId: issued.offlineId,
  };
  if (issued.petClientOperationId) {
    return { petClientOperationId: issued.petClientOperationId, ...details };
  }
  return issued.petId ? { petId: issued.petId, ...details } : null;
}
