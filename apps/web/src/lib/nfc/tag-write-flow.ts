import type { TagActionResult } from "@/app/actions/tags";

export interface WebTagReservation {
  tagId: string;
  label: string;
  payload: string;
}

export type WebTagInspection =
  | { kind: "blank"; serialNumber?: string | null }
  | { kind: "same-reservation"; payload: string; serialNumber?: string | null }
  | { kind: "occupied"; message: string };

/**
 * Only truly empty tags are writable. Existing data is accepted solely when
 * it is the exact payload of this reservation, which is recovery confirmation
 * and does not write to the chip again.
 */
export function classifyTagContents(
  recordCount: number,
  existing: string | null,
  reservationPayload: string | undefined,
  serialNumber?: string | null,
): WebTagInspection {
  if (recordCount === 0) return { kind: "blank", serialNumber };
  if (existing !== null && reservationPayload !== undefined && existing === reservationPayload) {
    return { kind: "same-reservation", payload: existing, serialNumber };
  }

  return {
    kind: "occupied",
    message:
      "This tag already carries data. It was left alone; tags with existing data cannot be overwritten.",
  };
}

/**
 * The single-click orchestration seam for web NFC. It is deliberately inert
 * until called from the user's button press, so mounting a card cannot reserve
 * an ID. Inspect first so only blank tags can enter a new write.
 */
export async function runWebTagWrite(options: {
  signal: AbortSignal;
  reservation?: WebTagReservation;
  /** Serial captured when this reservation's first blank tag was inspected. Null means unknown. */
  reservationChipSerialNumber?: string | null;
  inspect: (signal: AbortSignal) => Promise<WebTagInspection>;
  issue: () => Promise<WebTagReservation>;
  writeAndReadBack: (
    payload: string,
    overwrite: false,
    signal: AbortSignal,
  ) => Promise<{ payload: string; chipSerialNumber: string | null }>;
  confirm: (reservation: WebTagReservation, payload: string) => Promise<TagActionResult>;
  release: (tagId: string) => Promise<void>;
  onReservation?: (reservation: WebTagReservation, chipSerialNumber: string | null) => void;
  onReleased?: (reservation: WebTagReservation) => void;
}): Promise<TagActionResult> {
  const inspection = await options.inspect(options.signal);
  if (options.signal.aborted) throw new DOMException("The tag write was cancelled.", "AbortError");
  if (inspection.kind === "occupied") throw new Error(inspection.message);

  let reservation = options.reservation;
  let reservedHere = false;
  let writeStarted = false;

  try {
    if (inspection.kind === "same-reservation") {
      if (!reservation || inspection.payload !== reservation.payload) {
        throw new Error("This tag already contains an IdentiPet code and was left alone.");
      }
      if (
        options.reservationChipSerialNumber &&
        inspection.serialNumber &&
        inspection.serialNumber !== options.reservationChipSerialNumber
      ) {
        throw new Error("This is a different tag. The retained reservation was kept for recovery.");
      }
    } else if (reservation) {
      if (
        !options.reservationChipSerialNumber ||
        !inspection.serialNumber ||
        inspection.serialNumber !== options.reservationChipSerialNumber
      ) {
        throw new Error(
          "This blank tag cannot be verified as the original. Hold the original tag to recover the retained reservation.",
        );
      }
    } else if (!reservation) {
      reservation = await options.issue();
      reservedHere = true;
      options.onReservation?.(reservation, inspection.serialNumber?.trim() || null);
    }

    if (options.signal.aborted)
      throw new DOMException("The tag write was cancelled.", "AbortError");

    const verifiedPayload =
      inspection.kind === "same-reservation"
        ? { payload: inspection.payload, chipSerialNumber: inspection.serialNumber ?? null }
        : await (async () => {
            writeStarted = true;
            // Once write() is called, the original inspection alone cannot
            // prove which chip received the code if the operation is interrupted.
            options.onReservation?.(reservation!, null);
            return options.writeAndReadBack(reservation!.payload, false, options.signal);
          })();

    if (verifiedPayload.payload !== reservation.payload) {
      throw new Error(
        "The tag read-back did not match the code just written. Keep holding the tag and retry.",
      );
    }

    if (inspection.kind !== "same-reservation") {
      options.onReservation?.(reservation, verifiedPayload.chipSerialNumber?.trim() || null);
    }

    const result = await options.confirm(reservation, verifiedPayload.payload);
    if (result.status !== "success") throw new Error(result.message);
    return result;
  } catch (error) {
    if (reservedHere && reservation && !writeStarted) {
      await options.release(reservation.tagId);
      options.onReleased?.(reservation);
    }
    throw error;
  }
}
