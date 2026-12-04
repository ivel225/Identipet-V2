"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { resolveTagPayload } from "@/app/actions/scan";
import type { TagActionResult } from "@/app/actions/tags";
import { CopyButton } from "@/components/ui/copy-button";
import { TagIdEditor } from "@/components/tags/tag-id-editor";
import { useNfcSupport } from "@/lib/nfc/support";
import {
  classifyTagContents,
  runWebTagWrite,
  type WebTagInspection,
  type WebTagReservation,
} from "@/lib/nfc/tag-write-flow";

type Phase =
  | { kind: "idle" }
  | { kind: "preparing" }
  | { kind: "holding" }
  | { kind: "settling" }
  | { kind: "writing"; label: string }
  | { kind: "verifying"; label: string }
  | { kind: "success"; reservation: WebTagReservation; message: string }
  | { kind: "error"; message: string };

function textRecord(message: NDEFMessage): string | null {
  for (const record of message.records) {
    if (record.recordType !== "text" || !record.data) continue;
    try {
      return new TextDecoder(record.encoding ?? "utf-8").decode(record.data);
    } catch {
      return null;
    }
  }
  return null;
}

function waitForReading(
  reader: NDEFReader,
  signal: AbortSignal,
  accept: (message: NDEFMessage, serialNumber: string | null) => string | null,
): Promise<{ value: string; serialNumber: string | null }> {
  return new Promise((resolve, reject) => {
    let timer = 0;
    const cleanup = () => {
      window.clearTimeout(timer);
      reader.removeEventListener("reading", onReading);
      reader.removeEventListener("readingerror", onError);
      signal.removeEventListener("abort", onAbort);
    };
    const onReading = (event: Event) => {
      const reading = event as NDEFReadingEvent;
      const serialNumber = reading.serialNumber?.trim() || null;
      const value = accept(reading.message, serialNumber);
      if (value === null) return;
      cleanup();
      resolve({ value, serialNumber });
    };
    const onError = () => {
      cleanup();
      reject(new Error("The tag could not be read. Keep it against the phone and try again."));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("The tag write was cancelled.", "AbortError"));
    };

    reader.addEventListener("reading", onReading);
    reader.addEventListener("readingerror", onError);
    signal.addEventListener("abort", onAbort, { once: true });
    timer = window.setTimeout(() => {
      cleanup();
      reject(new Error("Read-back timed out. Keep holding the tag and retry."));
    }, 20_000);
    if (signal.aborted) onAbort();
  });
}

async function inspectTag(
  reader: NDEFReader,
  signal: AbortSignal,
  reservation: WebTagReservation | null,
): Promise<WebTagInspection> {
  const inspected: { message: NDEFMessage | null; serialNumber: string | null } = {
    message: null,
    serialNumber: null,
  };
  const messagePromise = waitForReading(reader, signal, (message, serialNumber) => {
    inspected.message = message;
    inspected.serialNumber = serialNumber;
    return JSON.stringify(message.records.map((record) => ({ type: record.recordType })));
  });
  // scan() can fail before the reading promise is awaited. Keep its eventual
  // abort rejection handled; the caller aborts this attempt in its finally.
  void messagePromise.catch(() => {});
  await reader.scan({ signal });
  await messagePromise;

  const message = inspected.message;
  if (!message) {
    return { kind: "occupied", message: "The tag could not be checked, so it was left alone." };
  }

  const existing = textRecord(message);
  const contents = classifyTagContents(
    message.records.length,
    existing,
    reservation?.payload,
    inspected.serialNumber,
  );
  if (contents.kind !== "occupied") return contents;
  if (existing === null) return contents;

  const resolution = await resolveTagPayload(existing);
  if (resolution.result === "known") {
    return {
      kind: "occupied",
      message: `This IdentiPet tag is active for ${resolution.pet.name}. It was left alone; no new number was reserved.`,
    };
  }
  if (resolution.result === "unassigned") {
    return {
      kind: "occupied",
      message: `This IdentiPet tag (${resolution.label}) is already in storage. It was left alone; no new number was reserved.`,
    };
  }
  if (resolution.result === "inactive") {
    return {
      kind: "occupied",
      message: `This IdentiPet tag is inactive. ${resolution.detail} No new number was reserved.`,
    };
  }
  return {
    kind: "occupied",
    message:
      "This tag already carries data. It was left alone; tags with existing data cannot be overwritten.",
  };
}

/** Reserve only after the click; inspect and read back while the tag stays held. */
export function TagWriter({
  issue,
  confirm,
  buttonLabel = "Write new tag",
  linkedPetName,
  showWriteAnother = true,
  onSuccess,
  disabled = false,
}: {
  issue: () => Promise<WebTagReservation>;
  confirm: (reservation: WebTagReservation, payload: string) => Promise<TagActionResult>;
  buttonLabel?: string;
  linkedPetName?: string;
  showWriteAnother?: boolean;
  onSuccess?: (reservation: WebTagReservation, message: string) => void;
  disabled?: boolean;
}) {
  const support = useNfcSupport();
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const activeController = useRef<AbortController | null>(null);
  const reservationRef = useRef<WebTagReservation | null>(null);
  const reservationChipSerialNumberRef = useRef<string | null>(null);
  const activeAttempt = useRef(0);
  const runInFlight = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeController.current?.abort();
    };
  }, []);

  async function startWrite() {
    if (support !== "supported" || runInFlight.current) return;

    runInFlight.current = true;
    const attempt = ++activeAttempt.current;
    let attemptReservation = reservationRef.current;
    const controller = new AbortController();
    activeController.current?.abort();
    activeController.current = controller;
    setPhase({ kind: "preparing" });

    try {
      const reader = new NDEFReader();

      const result = await runWebTagWrite({
        signal: controller.signal,
        reservation: attemptReservation ?? undefined,
        reservationChipSerialNumber: attemptReservation
          ? reservationChipSerialNumberRef.current
          : undefined,
        inspect: async (signal) => {
          if (mounted.current && attempt === activeAttempt.current) setPhase({ kind: "holding" });
          return inspectTag(reader, signal, attemptReservation);
        },
        issue: async () => {
          if (mounted.current && attempt === activeAttempt.current) setPhase({ kind: "preparing" });
          attemptReservation = await issue();
          return attemptReservation;
        },
        writeAndReadBack: async (payload, overwrite, signal) => {
          if (mounted.current && attempt === activeAttempt.current) {
            setPhase({ kind: "writing", label: attemptReservation?.label ?? "" });
          }
          const readBackPromise = waitForReading(reader, signal, (message) => {
            const value = textRecord(message);
            return value === payload ? value : null;
          });
          // If write() rejects, the controller is aborted in finally and this
          // promise rejects before the normal read-back await.
          void readBackPromise.catch(() => {});
          await reader.write(
            { records: [{ recordType: "text", data: payload }] },
            { overwrite, signal },
          );
          if (mounted.current && attempt === activeAttempt.current) {
            setPhase({ kind: "verifying", label: attemptReservation?.label ?? "" });
          }
          const reading = await readBackPromise;
          return { payload: reading.value, chipSerialNumber: reading.serialNumber };
        },
        confirm,
        release: async (tagId) => {
          const response = await fetch(`/api/tags/${encodeURIComponent(tagId)}/action`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: "release_unwritten" }),
            cache: "no-store",
            credentials: "same-origin",
          });
          if (!response.ok) {
            throw new Error(
              "The unused reservation could not be released. Ask an administrator before retrying.",
            );
          }
        },
        onReservation: (reservation, chipSerialNumber) => {
          // Keep a reservation returned after the user cancelled while issue()
          // was pending. If release then fails, it must remain recoverable.
          attemptReservation = reservation;
          reservationRef.current = reservation;
          reservationChipSerialNumberRef.current = chipSerialNumber;
        },
        onReleased: (reservation) => {
          // Cancellation invalidates the attempt before its pre-write release
          // finishes. No new attempt can start while runInFlight is true, so
          // clear this exact reservation even when that attempt is stale.
          if (reservationRef.current?.tagId !== reservation.tagId) return;
          attemptReservation = null;
          reservationRef.current = null;
          reservationChipSerialNumberRef.current = null;
        },
      });

      const reservation = attemptReservation;
      if (!reservation)
        throw new Error(
          "The tag was confirmed but its printed ID is unavailable. Refresh Tag storage.",
        );
      reservationRef.current = null;
      reservationChipSerialNumberRef.current = null;
      activeController.current = null;
      // confirm() cannot be canceled once the server receives it. A user
      // pressing Cancel while it is in flight must still see the real result.
      if (mounted.current) {
        const petName = result.petName ?? linkedPetName;
        setPhase({
          kind: "success",
          reservation,
          message: `Ready: ${reservation.label} is active${petName ? ` and linked to ${petName}` : " and ready to link"}.`,
        });
        onSuccess?.(
          reservation,
          `Ready: ${reservation.label} is active${petName ? ` and linked to ${petName}` : " and ready to link"}.`,
        );
        if (showWriteAnother) router.refresh();
      }
    } catch (error) {
      if (mounted.current && attempt === activeAttempt.current) {
        const name = error instanceof DOMException ? error.name : "";
        setPhase(
          name === "AbortError"
            ? { kind: "idle" }
            : {
                kind: "error",
                message:
                  error instanceof Error
                    ? error.message
                    : "The tag could not be written. Try again.",
              },
        );
      } else if (
        mounted.current &&
        !(error instanceof DOMException && error.name === "AbortError")
      ) {
        // A canceled pre-write attempt can still fail to release its newly
        // issued reservation. Keep the error visible so staff can retry safely.
        setPhase({
          kind: "error",
          message:
            error instanceof Error ? error.message : "The tag could not be written. Try again.",
        });
      }
    } finally {
      // A successful NFC scan remains active until its AbortSignal is ended.
      // Always stop it so later tag taps don't enter a completed attempt.
      controller.abort();
      if (activeAttempt.current === attempt) activeController.current = null;
      runInFlight.current = false;
      if (mounted.current && attempt !== activeAttempt.current) {
        setPhase((current) => (current.kind === "settling" ? { kind: "idle" } : current));
      }
    }
  }

  function cancel() {
    activeAttempt.current += 1;
    activeController.current?.abort();
    activeController.current = null;
    setPhase({ kind: "settling" });
  }

  if (support === "insecure" || support === "unsupported") {
    return (
      <p className="text-text-subtle mt-2 text-xs">
        NFC tag writing requires the IdentiPet Android app or Chrome on Android over HTTPS.
      </p>
    );
  }

  if (support === "checking") return null;

  return (
    <div className="mt-3">
      {phase.kind === "preparing" ||
      phase.kind === "holding" ||
      phase.kind === "settling" ||
      phase.kind === "writing" ||
      phase.kind === "verifying" ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="text-text text-sm font-medium">
            {phase.kind === "preparing"
              ? "Preparing Tag ID…"
              : phase.kind === "settling"
                ? "Finishing safely…"
                : phase.kind === "holding"
                  ? "Hold the blank tag flat against the phone…"
                  : phase.kind === "writing"
                    ? `Writing ${phase.label}…`
                    : `Verifying & activating ${phase.label}…`}
          </p>
          {phase.kind !== "settling" ? (
            <button
              type="button"
              onClick={cancel}
              className="border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
            >
              Cancel
            </button>
          ) : null}
        </div>
      ) : phase.kind === "success" ? (
        onSuccess ? null : (
          <div
            className="border-success/40 bg-success-soft rounded-xl border p-4"
            role="status"
            data-testid="tag-write-success"
          >
            <p className="text-success text-sm font-semibold">{phase.message}</p>
            <p className="text-text my-2 font-mono text-2xl font-bold tracking-wide">
              {phase.reservation.label}
            </p>
            <details className="mb-3">
              <summary className="text-primary min-h-11 cursor-pointer py-2 text-sm font-medium">
                More options
              </summary>
              <TagIdEditor
                tagId={phase.reservation.tagId}
                label={phase.reservation.label}
                testId="stock-tag-id"
                onLabelChange={(label) =>
                  setPhase((current) =>
                    current.kind === "success"
                      ? { ...current, reservation: { ...current.reservation, label } }
                      : current,
                  )
                }
              />
            </details>
            <div className="flex flex-wrap items-center gap-2">
              <CopyButton
                value={phase.reservation.label}
                label={`tag ID ${phase.reservation.label}`}
              />
              {showWriteAnother ? (
                <button
                  type="button"
                  onClick={() => setPhase({ kind: "idle" })}
                  className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium"
                >
                  Write another tag
                </button>
              ) : null}
            </div>
          </div>
        )
      ) : (
        <>
          <button
            type="button"
            onClick={() => void startWrite()}
            disabled={support !== "supported" || disabled}
            className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center rounded-lg px-3.5 text-sm font-medium disabled:opacity-60"
          >
            {phase.kind === "error" ? "Retry tag write" : buttonLabel}
          </button>
          {phase.kind === "error" ? (
            <p role="alert" className="text-danger mt-2 text-sm">
              {phase.message}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
