import type { DeviceTagIssued } from "@identipet/domain";

/**
 * Where the tag-assignment screen is, and what its buttons may do.
 *
 * Kept out of `components/tag-assign.tsx` for the reason `theme-choice.ts` is
 * kept out of the component that uses it: everything here is a decision, and a
 * module that imports React Native cannot be loaded by a test at all — the
 * runtime's own source is Flow, and the transform stops at the first type
 * annotation. Logic that only lives beside a `View` is logic nothing can check.
 */

export type Stage =
  | { kind: "searching" }
  /**
   * A code is being issued for this pet, right now.
   *
   * The pet id is carried because without it this stage cannot say WHICH row
   * is in flight, and a spinner on every row is a different lie from no
   * spinner at all.
   */
  | { kind: "issuing"; petId: string }
  | { kind: "ready"; issued: DeviceTagIssued }
  | { kind: "writing"; issued: DeviceTagIssued }
  | { kind: "written"; issued: DeviceTagIssued; locked: boolean; lockFailed?: boolean };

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
 * its tag row is live. That pet then holds a tag that reached no collar and,
 * because one live tag per pet is a partial unique index, cannot be issued
 * another until somebody notices and deactivates the orphan.
 */
export function assignControl(
  issuingPetId: string | null,
  petId: string,
): { busy: boolean; disabled: boolean } {
  return { busy: issuingPetId === petId, disabled: issuingPetId !== null };
}
