"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { resolveTagPayload, type ScanResolution } from "@/app/actions/scan";
import { Badge, Card, VaccinationBadge, SectionLabel } from "@/components/ui/primitives";
import { BlankTagAssign } from "@/components/scan/blank-tag-assign";
import { formatTagPayload, toTagPayload } from "@identipet/domain";

type NfcSupport = "checking" | "supported" | "unsupported";

type ScanPhase =
  | { kind: "idle" }
  | { kind: "arming" }
  | { kind: "listening" }
  | { kind: "resolving" }
  | { kind: "permission_denied" }
  | { kind: "read_error"; message: string }
  | { kind: "resolved"; resolution: ScanResolution }
  /**
   * The tag was read and carried no record at all.
   *
   * Distinct from `resolved` with a malformed outcome, because a BLANK tag is
   * not a fault — it is a new tag waiting to be assigned, and the difference
   * decides whether the screen apologises or offers to provision it.
   *
   * Only the client can tell the two apart. The resolver receives the payload
   * as a string and prefixes it, so an empty read reaches the server looking
   * like a badly formed code rather than an empty one; the reader here is the
   * only place that knows there was no text record to begin with.
   */
  | { kind: "blank" };

/** Pulls the first text record out of an NDEF message. */
function readTextRecord(message: NDEFMessage): string | null {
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

/**
 * Web NFC availability is a browser fact that differs between the server and
 * the device, and never changes once the page is running.
 *
 * `useSyncExternalStore` is the right tool rather than an effect: the server
 * snapshot renders "checking", the client resolves the real answer on its very
 * first render, and there is no cascading setState and no flash of the wrong
 * message. The subscribe function is intentionally inert — nothing can change
 * this value mid-session.
 */
const NEVER_CHANGES = () => () => {};

function useNfcSupport(): NfcSupport {
  return useSyncExternalStore<NfcSupport>(
    NEVER_CHANGES,
    () => ("NDEFReader" in window ? "supported" : "unsupported"),
    () => "checking",
  );
}

export function ScanPanel({ canManageTags = false }: { canManageTags?: boolean }) {
  const support = useNfcSupport();
  const [phase, setPhase] = useState<ScanPhase>({ kind: "idle" });
  const [manualToken, setManualToken] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  // Abort any in-flight scan when the screen goes away, so the NFC radio is
  // not left listening after the user navigates on.
  useEffect(() => () => abortRef.current?.abort(), []);

  const resolve = useCallback(async (payload: string) => {
    setPhase({ kind: "resolving" });
    try {
      const resolution = await resolveTagPayload(payload);
      setPhase({ kind: "resolved", resolution });
    } catch {
      setPhase({
        kind: "read_error",
        message: "The tag could not be checked. Try again, or work offline and sync later.",
      });
    }
  }, []);

  /**
   * A tag that carried nothing.
   *
   * Still sent to the resolver, which records the scan — a stream of blank
   * reads from one device is worth the same attention as a stream of unknown
   * ones, and skipping the round trip because the answer is predictable would
   * put a hole in the only record of what a device did. Its outcome is
   * discarded: the phase below is more specific than anything it can return.
   */
  const blank = useCallback(async () => {
    setPhase({ kind: "resolving" });
    try {
      await resolveTagPayload("");
    } catch {
      // The record is best-effort. Being unable to log it must not stop the
      // person in front of the tag from provisioning it.
    }
    setPhase({ kind: "blank" });
  }, []);

  /**
   * Web NFC requires a user gesture — this can only be called from a click
   * handler. Chrome will reject a scan started on page load.
   */
  const startScan = useCallback(async () => {
    setPhase({ kind: "arming" });

    try {
      const reader = new NDEFReader();
      const controller = new AbortController();
      abortRef.current?.abort();
      abortRef.current = controller;

      reader.addEventListener("readingerror", () => {
        setPhase({
          kind: "read_error",
          message: "The tag could not be read. Reposition the phone over the collar and try again.",
        });
      });

      reader.addEventListener("reading", (event) => {
        const text = readTextRecord(event.message);
        controller.abort();

        if (text === null) {
          void blank();
          return;
        }

        void resolve(text);
      });

      await reader.scan({ signal: controller.signal });
      setPhase({ kind: "listening" });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      if (name === "NotAllowedError") {
        setPhase({ kind: "permission_denied" });
      } else {
        setPhase({
          kind: "read_error",
          message:
            "NFC could not be started. Check that NFC is switched on in your phone settings.",
        });
      }
    }
  }, [resolve, blank]);

  const submitManual = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = manualToken.trim();
      if (!trimmed) return;
      // Shared normaliser: accepts a bare typed code or a full scanned payload.
      void resolve(toTagPayload(trimmed));
    },
    [manualToken, resolve],
  );

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setPhase({ kind: "idle" });
    setManualToken("");
  }, []);

  return (
    <div className="space-y-4">
      {/*
        The NFC card is only rendered where NFC can actually work.

        Web NFC exists in Chrome on Android and nowhere else, so on every
        desktop this was a warning-toned block explaining a limitation, sitting
        above the control that does the job and pushing it down the page. Wrong
        emphasis for the busiest screen in the product: it made the ordinary
        desktop case look like a fault.

        Where a device can scan, this leads, because it is the primary action.
        Where it cannot, the explanation collapses to one line underneath the
        code entry, which is where it belongs.
      */}
      {support === "supported" || support === "checking" ? (
        <Card elevation="resting">
          <SectionLabel id="scan-nfc">Tap a collar tag</SectionLabel>

          {support === "checking" ? (
            <p className="text-text-muted text-sm">Checking NFC availability…</p>
          ) : (
            <>
              <p className="text-text-muted text-sm leading-relaxed">
                Press the button, then hold the back of the phone against the collar tag.
              </p>
              <button
                type="button"
                onClick={startScan}
                disabled={phase.kind === "listening" || phase.kind === "resolving"}
                className="bg-primary text-primary-fg hover:bg-primary-hover shadow-resting mt-4 flex min-h-14 w-full items-center justify-center rounded-md px-4 text-[0.9375rem] font-medium transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.99] disabled:opacity-60"
              >
                {phase.kind === "listening"
                  ? "Waiting for a tag…"
                  : phase.kind === "resolving"
                    ? "Checking…"
                    : "Start NFC scan"}
              </button>
            </>
          )}

          <p aria-live="polite" className="sr-only">
            {phase.kind === "listening" ? "Ready. Hold the phone against the tag." : ""}
          </p>
        </Card>
      ) : null}

      {/* ---------------- Code entry ---------------- */}
      <Card elevation="resting">
        <SectionLabel id="scan-code">Enter tag code</SectionLabel>
        <p className="text-text-muted text-sm leading-relaxed">
          {support === "unsupported"
            ? "Scan the QR code printed on the tag, or type the code beneath it."
            : "Use this when NFC is unavailable, or scan the QR code printed on the tag — it carries the same code."}
        </p>

        <form onSubmit={submitManual} className="mt-4 space-y-3">
          <div>
            <label htmlFor="manual-token" className="mb-1.5 block text-sm font-medium">
              Tag code
            </label>
            {/*
              Mono, with the tracking opened up. This is 32 hexadecimal
              characters read off a collar in whatever light the doorstep has,
              and proportional type turns that into a smear.
            */}
            <input
              id="manual-token"
              value={manualToken}
              onChange={(e) => setManualToken(e.target.value)}
              placeholder="32-character tag code"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              className="border-border-strong bg-surface-raised min-h-12 w-full rounded-md border px-3.5 font-mono text-[0.9375rem] tracking-[0.06em]"
            />
          </div>

          <button
            type="submit"
            disabled={!manualToken.trim() || phase.kind === "resolving"}
            className={`flex min-h-12 w-full items-center justify-center rounded-md px-4 text-sm font-medium transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.99] disabled:opacity-60 ${
              // With no NFC this is the only way through, so it takes the
              // primary weight instead of sitting as a secondary control
              // beside an action that cannot run.
              support === "unsupported"
                ? "bg-primary text-primary-fg hover:bg-primary-hover shadow-resting"
                : "border-border-strong hover:bg-surface-sunken border"
            }`}
          >
            Look up
          </button>
        </form>

        {support === "unsupported" ? (
          <p className="border-border-base text-text-subtle mt-4 border-t pt-3 text-xs leading-relaxed">
            Tapping a tag needs Web NFC, which runs only in Chrome on Android. The code above
            resolves the same tag on any device.
          </p>
        ) : null}
      </Card>

      {/* ---------------- Outcome ---------------- */}
      <ScanOutcome phase={phase} onReset={reset} canManageTags={canManageTags} />
    </div>
  );
}

function ScanOutcome({
  phase,
  onReset,
  canManageTags,
}: {
  phase: ScanPhase;
  onReset: () => void;
  canManageTags: boolean;
}) {
  if (phase.kind === "idle" || phase.kind === "arming" || phase.kind === "listening") return null;

  if (phase.kind === "blank") {
    return (
      <div className="space-y-3">
        <Card>
          <p className="text-sm font-semibold">This tag is blank</p>
          <p className="text-text-muted mt-1 text-sm">
            It was read successfully and carries nothing, which is how a tag arrives from the
            supplier.
          </p>
          <button
            type="button"
            onClick={onReset}
            className="border-border-strong hover:bg-surface-sunken mt-3 inline-flex min-h-11 items-center rounded-lg border px-3.5 text-sm font-medium"
          >
            Scan another tag
          </button>
        </Card>

        {/*
          Offered only to somebody who may issue tags. The server action checks
          the same capability for itself — this decides whether the control is
          shown, never whether it is allowed.
        */}
        {canManageTags ? <BlankTagAssign /> : null}
      </div>
    );
  }

  if (phase.kind === "resolving") {
    return (
      <Card>
        <p aria-live="polite" className="text-text-muted text-sm">
          Checking the tag…
        </p>
      </Card>
    );
  }

  if (phase.kind === "permission_denied") {
    return (
      <Outcome tone="danger" title="NFC permission was declined">
        <p>
          The browser blocked NFC access. Allow it for this site in Chrome&rsquo;s site settings,
          then start the scan again. You can use the code entry above in the meantime.
        </p>
      </Outcome>
    );
  }

  if (phase.kind === "read_error") {
    return (
      <Outcome tone="danger" title="Could not read the tag">
        <p>{phase.message}</p>
        <ResetButton onReset={onReset} />
      </Outcome>
    );
  }

  const { resolution } = phase;

  switch (resolution.result) {
    case "known": {
      const pet = resolution.pet;
      return (
        <Outcome tone="success" title={pet.name}>
          <div className="flex flex-wrap gap-2">
            <Badge tone="neutral">{pet.species}</Badge>
            {pet.breed ? <Badge tone="neutral">{pet.breed}</Badge> : null}
            <VaccinationBadge standing={pet.vaccinationStanding} />
          </div>

          {pet.distinguishingMarks ? (
            <p className="mt-2 text-sm">
              <span className="text-text-subtle">Markings: </span>
              {pet.distinguishingMarks}
            </p>
          ) : null}

          {pet.owner ? (
            <div className="border-border-base mt-3 border-t pt-3 text-sm">
              <p className="font-medium">{pet.owner.fullName}</p>
              <p className="text-text-muted">
                {[pet.owner.contactNumber, pet.owner.barangayName].filter(Boolean).join(" · ")}
              </p>
            </div>
          ) : (
            <p className="border-border-base text-text-muted mt-3 border-t pt-3 text-xs">
              Owner contact details are not included for your role.
            </p>
          )}

          <div className="mt-3 flex flex-wrap gap-2">
            <Link
              href={`/pets/${pet.petId}`}
              className="bg-primary text-primary-fg hover:bg-primary-hover rounded-lg px-3.5 py-2 text-sm font-medium"
            >
              Open full profile
            </Link>
            <ResetButton onReset={onReset} label="Scan another" />
          </div>
        </Outcome>
      );
    }

    case "unknown":
      return (
        <Outcome tone="warning" title="Tag not recognised">
          <p>
            This tag is readable but is not registered in IdentiPet. If the animal is not yet
            registered, you can start a new registration draft.
          </p>
          <ResetButton onReset={onReset} />
        </Outcome>
      );

    case "inactive":
      return (
        <Outcome tone="warning" title="Tag is no longer active">
          <p>{resolution.detail}</p>
          <ResetButton onReset={onReset} />
        </Outcome>
      );

    case "malformed":
      return (
        <Outcome tone="danger" title="Unreadable tag">
          <p>{resolution.detail}</p>
          <ResetButton onReset={onReset} />
        </Outcome>
      );

    case "unauthorized":
      return (
        <Outcome tone="danger" title="Not permitted">
          <p>Your account is not permitted to resolve tags. Contact an administrator.</p>
        </Outcome>
      );

    case "rate_limited":
      return (
        <Outcome tone="danger" title="Too many scans">
          <p>
            Too many lookups in a short period. Wait {resolution.retryAfterSeconds} seconds and try
            again.
          </p>
        </Outcome>
      );
  }
}

function Outcome({
  tone,
  title,
  children,
}: {
  tone: "success" | "warning" | "danger";
  title: string;
  children: React.ReactNode;
}) {
  const border =
    tone === "success"
      ? "border-success/40"
      : tone === "warning"
        ? "border-warning/40"
        : "border-danger/40";

  return (
    <Card className={border}>
      <div role="status" aria-live="polite">
        <h2 className="text-base font-semibold">{title}</h2>
        <div className="text-text-muted mt-1 text-sm">{children}</div>
      </div>
    </Card>
  );
}

function ResetButton({ onReset, label = "Try again" }: { onReset: () => void; label?: string }) {
  return (
    <button
      type="button"
      onClick={onReset}
      className="border-border-strong hover:bg-surface-sunken mt-3 rounded-lg border px-3.5 py-2 text-sm font-medium"
    >
      {label}
    </button>
  );
}

/** Re-exported so the tag-issuing screen (Chunk 15) shares one payload format. */
export { formatTagPayload };
