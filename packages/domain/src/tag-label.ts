/**
 * The readable label printed on a collar, beside the chip.
 *
 * A tag carries two identifiers and they must never be confused:
 *
 *   * the TOKEN on the chip — 128 random bits, stored only as a hash, the one
 *     thing that resolves a scan to an animal;
 *   * the LABEL on the plastic — something like `CDO-0042`, typed by staff and
 *     read aloud over a counter, so a tag can be named without a phone.
 *
 * The label is deliberately NOT a way to look an animal up. It is short,
 * sequential in practice and printed where anyone can read it, so a screen
 * that resolved labels would let somebody step through `CDO-0001`,
 * `CDO-0002`, … and browse the register — exactly what the random token
 * exists to prevent. It is shown on a record and recorded in the audit trail.
 *
 * Normalised to upper case so `cdo-42` and `CDO-42` are one label, which is
 * what the unique index in migration 035 enforces.
 */

export const TAG_LABEL_MAX = 24;

/**
 * Whether typed input is a printed label (like `CDO-000001`) rather than a
 * tag's code.
 *
 * Labels are deliberately never resolved — see above — so a lookup of one
 * fails. Recognising the shape lets a scan screen say "that is the printed ID;
 * tap the tag" instead of reporting a malformed token, which reads as a broken
 * tag to somebody holding a perfectly good one.
 */
export function looksLikeTagLabel(raw: string): boolean {
  const value = raw.trim();
  if (value === "" || /^identipet:/i.test(value) || /^[0-9a-f]{32}$/i.test(value)) return false;
  return /^[A-Z]{2,}[A-Z0-9]*-\d+$/i.test(value);
}

const LABEL_PATTERN = /^[A-Z0-9][A-Z0-9-]*$/;

export type TagLabelResult = { ok: true; label: string | null } | { ok: false; message: string };

/**
 * Parses what somebody typed. An empty field is `null` — a tag without a
 * label is ordinary — and anything else must be a label the database accepts.
 *
 * Takes `unknown` because it runs behind a Server Action and a device route,
 * both of which receive whatever a caller chooses to send.
 */
export function parseTagLabel(raw: unknown): TagLabelResult {
  if (raw === undefined || raw === null) return { ok: true, label: null };
  if (typeof raw !== "string") return { ok: false, message: "The tag label must be text." };

  const label = raw.trim().toUpperCase();
  if (label === "") return { ok: true, label: null };

  if (label.length > TAG_LABEL_MAX) {
    return {
      ok: false,
      message: `Keep the tag label to ${TAG_LABEL_MAX} characters or fewer.`,
    };
  }
  if (!LABEL_PATTERN.test(label)) {
    return {
      ok: false,
      message:
        "Use letters, numbers and hyphens only for the tag label, starting with a letter or number — for example CDO-0042.",
    };
  }
  return { ok: true, label };
}
