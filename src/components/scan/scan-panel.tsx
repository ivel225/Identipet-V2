"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { resolveTagPayload, type ScanResolution } from "@/app/actions/scan";
import { Badge, Card, VaccinationBadge } from "@/components/ui/primitives";
import { formatTagPayload, TAG_PAYLOAD_PREFIX } from "@/lib/domain/tag-token";

type NfcSupport = "checking" | "supported" | "unsupported";

type ScanPhase =
  | { kind: "idle" }
  | { kind: "arming" }
  | { kind: "listening" }
  | { kind: "resolving" }
  | { kind: "permission_denied" }
  | { kind: "read_error"; message: string }
  | { kind: "resolved"; resolution: ScanResolution };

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

export function ScanPanel() {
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
        void resolve(text ?? "");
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
  }, [resolve]);

  const submitManual = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = manualToken.trim();
      if (!trimmed) return;
      // Accept either a bare token or a full payload, so a QR scan or a typed
      // code both work.
      const payload = trimmed.startsWith(TAG_PAYLOAD_PREFIX)
        ? trimmed
        : `${TAG_PAYLOAD_PREFIX}${trimmed.toLowerCase()}`;
      void resolve(payload);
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
      {/* ---------------- NFC availability ---------------- */}
      <Card>
        <h2 className="text-sm font-semibold">Tap a collar tag</h2>

        {support === "checking" ? (
          <p className="text-text-muted mt-1 text-sm">Checking NFC availability…</p>
        ) : support === "unsupported" ? (
          <div className="border-warning/40 bg-warning-soft text-warning mt-2 rounded-lg border p-3 text-sm">
            <p className="font-medium">NFC scanning is not available in this browser</p>
            <p className="mt-1">
              Web NFC works only in Chrome on Android. On desktop, or in another mobile browser, use
              the code entry below — it resolves the same tag.
            </p>
          </div>
        ) : (
          <>
            <p className="text-text-muted mt-1 text-sm">
              Press the button, then hold the back of the phone against the collar tag.
            </p>
            <button
              type="button"
              onClick={startScan}
              disabled={phase.kind === "listening" || phase.kind === "resolving"}
              className="bg-primary text-primary-fg hover:bg-primary-hover mt-3 w-full rounded-lg px-4 py-3 text-sm font-medium disabled:opacity-60"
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

      {/* ---------------- Manual / QR fallback ---------------- */}
      <Card>
        <h2 className="text-sm font-semibold">Enter tag code</h2>
        <p className="text-text-muted mt-1 text-sm">
          Use this when NFC is unavailable, or scan the QR code printed on the tag — it carries the
          same code.
        </p>

        <form onSubmit={submitManual} className="mt-3 flex flex-wrap gap-2">
          <label htmlFor="manual-token" className="sr-only">
            Tag code
          </label>
          <input
            id="manual-token"
            value={manualToken}
            onChange={(e) => setManualToken(e.target.value)}
            placeholder="32-character tag code"
            autoComplete="off"
            spellCheck={false}
            className="border-border-strong bg-surface-raised min-w-0 flex-1 rounded-lg border px-3 py-2 font-mono text-sm"
          />
          <button
            type="submit"
            disabled={!manualToken.trim() || phase.kind === "resolving"}
            className="border-border-strong hover:bg-surface-sunken rounded-lg border px-3.5 py-2 text-sm font-medium disabled:opacity-60"
          >
            Look up
          </button>
        </form>
      </Card>

      {/* ---------------- Outcome ---------------- */}
      <ScanOutcome phase={phase} onReset={reset} />
    </div>
  );
}

function ScanOutcome({ phase, onReset }: { phase: ScanPhase; onReset: () => void }) {
  if (phase.kind === "idle" || phase.kind === "arming" || phase.kind === "listening") return null;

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
