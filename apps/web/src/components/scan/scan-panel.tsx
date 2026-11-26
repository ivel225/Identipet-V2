"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { updateRecentActivity, useRecentActivity } from "@/components/auth/recent-activity";
import {
  clearRecentActivity,
  lookupOutcomeWord,
  normaliseTypedTagLabel,
  readRecentLookups,
  rememberLookup,
} from "@/lib/session/recent-activity";
import { resolveTagPayload, type ScanResolution } from "@/app/actions/scan";
import { confirmScannedStockTag } from "@/app/actions/tags";
import { afterPaint, beginAttempt, complete, handOver } from "@/lib/perf/client";
import {
  performanceOutcomeFor,
  type PerformanceAttempt,
  type PerformanceStatus,
} from "@identipet/domain";
import { Badge, Card, VaccinationBadge, SectionLabel } from "@/components/ui/primitives";
import { BlankTagAssign, type PetChoice } from "@/components/scan/blank-tag-assign";
import { nfcPermissionGranted, useNfcSupport } from "@/lib/nfc/support";
import { formatTagPayload, toTagPayload } from "@identipet/domain";

type ScanPhase =
  | { kind: "idle" }
  | { kind: "arming" }
  | { kind: "listening" }
  | { kind: "resolving" }
  | { kind: "permission_denied" }
  | { kind: "read_error"; message: string }
  /**
   * `source` says whether a chip was actually read. Only a read confirms that
   * a stock tag was written; a typed code proves somebody has the code.
   */
  | { kind: "resolved"; resolution: ScanResolution; payload: string; source: "nfc" | "typed" }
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

/** How long NFC stays held after a read opens a pet's profile. See ScanPanel. */
const NFC_RELEASE_DELAY_MS = 10_000;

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

export function ScanPanel({
  canManageTags = false,
  canRegister = false,
  profileId,
}: {
  canManageTags?: boolean;
  /** Whether to suggest starting a registration for an unknown tag. */
  canRegister?: boolean;
  profileId: string;
}) {
  const support = useNfcSupport();
  // Either way the code entry is the only way through; only the reason differs.
  const noNfc = support === "unsupported" || support === "insecure";
  const [phase, setPhase] = useState<ScanPhase>({ kind: "idle" });
  const [manualToken, setManualToken] = useState("");
  const lookups = readRecentLookups(useRecentActivity("lookup", profileId));
  const abortRef = useRef<AbortController | null>(null);
  /*
    Whether the next tag read is the one this press asked for.

    The session is deliberately NOT closed when a tag is read. On a real phone
    the collar is still against it when the result appears, and the moment
    Chrome releases NFC, Android hands that same tag to its own "New tag
    scanned — Empty tag" screen, which covers the result. The first physical
    test hit exactly that. So the session stays open while the result is shown,
    and this flag makes every read after the first one a no-op until somebody
    presses scan again.
  */
  const acceptingRef = useRef(false);
  /*
    The registered pet chosen on the write card, kept here because that card
    is gone by the time the tag is read back — which is when it is linked.
  */
  const [intended, setIntended] = useState<PetChoice | null>(null);

  const router = useRouter();
  /** Set when a read is about to open a pet's profile. See the cleanup below. */
  const openingProfileRef = useRef(false);

  /*
    Stop listening when the screen goes away, so the NFC radio is not left on
    after the user navigates on.

    Except right after a tag opened a pet's profile. The collar is still
    against the phone at that moment, and releasing NFC hands the tag straight
    to Android's own "New tag scanned" screen, which would cover the profile —
    the problem `acceptingRef` exists for. So the session is held a few seconds
    longer, ignoring every read, and then closed.
  */
  useEffect(
    () => () => {
      const controller = abortRef.current;
      if (openingProfileRef.current && controller) {
        window.setTimeout(() => controller.abort(), NFC_RELEASE_DELAY_MS);
      } else {
        controller?.abort();
      }
    },
    [],
  );

  /*
    Performance testing (off unless switched on under Account). The attempt
    starts at the user's action — the collar read, or the typed code
    submitted — and the lookup span wraps the request alone. An answer shown
    on this card closes the attempt once that card has painted; a known
    collar hands it to the pet's page, which closes it once the record has.
  */
  const awaitingPaintRef = useRef<{
    attempt: PerformanceAttempt;
    status: PerformanceStatus;
    errorCode: string | null;
  } | null>(null);
  useEffect(() => {
    const waiting = awaitingPaintRef.current;
    if (!waiting) return;
    if (phase.kind !== "resolved" && phase.kind !== "read_error") return;
    awaitingPaintRef.current = null;
    afterPaint(() => complete(waiting.attempt, waiting.status, waiting.errorCode));
  }, [phase]);

  const resolve = useCallback(
    async (payload: string, source: "nfc" | "typed", nfcWaitMs: number | null = null) => {
      const attempt = beginAttempt(source === "nfc" ? "scan_nfc" : "lookup_typed");
      attempt?.setNfcWait(nfcWaitMs);
      // Held offline, a server action waits for the signal; say so in the row.
      const startedOffline = typeof navigator !== "undefined" && !navigator.onLine;
      setPhase({ kind: "resolving" });
      try {
        attempt?.startLookup();
        const resolution = await resolveTagPayload(payload);
        if (profileId) {
          const label = source === "typed" ? normaliseTypedTagLabel(payload) : null;
          updateRecentActivity((storage) =>
            rememberLookup(storage, profileId, source, label, resolution),
          );
        }
        attempt?.endLookup();
        // The server's own share of the lookup, returned with the answer.
        attempt?.setServerSplit("lookup", resolution.serverTiming ?? null);
        if (attempt) {
          const outcome = performanceOutcomeFor(resolution.result);
          if (source === "nfc" && resolution.result === "known") {
            attempt.startRecord();
            handOver(resolution.pet.petId, attempt);
          } else {
            awaitingPaintRef.current = {
              attempt,
              status: outcome.status,
              errorCode: outcome.errorCode ?? (startedOffline ? "sent_after_offline" : null),
            };
          }
        }
        setPhase({ kind: "resolved", resolution, payload, source });
        /*
          A collar read over NFC that belongs to a pet opens its profile: the
          phone is at the animal, and the profile is what is wanted. A typed
          code keeps the result card — that is a deliberate lookup at a desk.
          The scan is already recorded by the resolver either way.
        */
        if (source === "nfc" && resolution.result === "known") {
          openingProfileRef.current = true;
          router.push(`/pets/${resolution.pet.petId}?scanned=1`);
        }
      } catch {
        attempt?.endLookup();
        const offline = typeof navigator !== "undefined" && !navigator.onLine;
        if (profileId) {
          updateRecentActivity((storage) =>
            rememberLookup(
              storage,
              profileId,
              source,
              source === "typed" ? normaliseTypedTagLabel(payload) : null,
              {
                result: offline ? "offline" : "server_error",
              },
            ),
          );
        }
        if (attempt) {
          awaitingPaintRef.current = {
            attempt,
            status: offline ? "failed_offline" : "failed_error",
            errorCode: offline ? null : "lookup_failed",
          };
        }
        setPhase({
          kind: "read_error",
          message: "The tag could not be checked. Try again, or work offline and sync later.",
        });
      }
    },
    [profileId, router],
  );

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
      const resolution = await resolveTagPayload("");
      if (profileId) {
        updateRecentActivity((storage) =>
          rememberLookup(storage, profileId, "nfc", null, resolution),
        );
      }
    } catch {
      // The record is best-effort. Being unable to log it must not stop the
      // person in front of the tag from provisioning it.
    }
    setPhase({ kind: "blank" });
  }, [profileId]);

  /**
   * Start listening for a tag.
   *
   * The first time, Web NFC requires a user gesture: this runs from the
   * button, and the press is what asks for permission. Once the site holds
   * that permission Chrome allows it without one — see `armIfPermitted`.
   */
  /**
   * `pressed` is true when somebody pressed "Start NFC scan": from that press
   * to the tag being read is the NFC wait. Armed on arrival, there is no press
   * to measure from, so there is no wait to report.
   */
  const startScan = useCallback(
    async (pressed: boolean) => {
      const pressedAt = pressed ? performance.now() : null;
      setPhase({ kind: "arming" });

      try {
        const reader = new NDEFReader();
        const controller = new AbortController();
        abortRef.current?.abort();
        abortRef.current = controller;

        reader.addEventListener("readingerror", () => {
          // A lingering collar misread after the result is shown is not news.
          if (!acceptingRef.current) return;
          acceptingRef.current = false;
          setPhase({
            kind: "read_error",
            message:
              "The tag could not be read. Reposition the phone over the collar and try again.",
          });
        });

        reader.addEventListener("reading", (event) => {
          // One tag per press. The session stays open — see `acceptingRef`.
          if (!acceptingRef.current) return;
          acceptingRef.current = false;
          const text = readTextRecord(event.message);

          if (text === null) {
            void blank();
            return;
          }

          void resolve(text, "nfc", pressedAt === null ? null : performance.now() - pressedAt);
        });

        acceptingRef.current = true;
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
    },
    [resolve, blank],
  );

  /*
    Listen straight away when the site already holds NFC permission.

    Without this a tag held to the phone before pressing the button went to
    Android's own "New tag scanned" screen, which shows the raw code and does
    nothing with it — the physical test hit exactly that. Chrome allows a scan
    without a tap once permission is granted, so this page arms itself on
    arrival and again after "Scan another tag". Only once on arrival:
    re-arming on every render would wipe a result off the screen.
  */
  const armIfPermitted = useCallback(async () => {
    if (support !== "supported") return;
    if (await nfcPermissionGranted()) void startScan(false);
  }, [support, startScan]);

  const armedOnArrival = useRef(false);
  useEffect(() => {
    if (support !== "supported" || armedOnArrival.current) return;
    armedOnArrival.current = true;
    void armIfPermitted();
  }, [support, armIfPermitted]);

  const submitManual = useCallback(
    (event: React.FormEvent) => {
      event.preventDefault();
      const trimmed = manualToken.trim();
      if (!trimmed) return;
      /*
        A printed tag ID (CDO-000001) goes to the resolver as typed; anything
        else is normalised as a tag code. The server decides either way.
      */
      const label = normaliseTypedTagLabel(trimmed);
      if (label) setManualToken(label);
      void resolve(label ?? toTagPayload(trimmed), "typed");
    },
    [manualToken, resolve],
  );

  const reset = useCallback(() => {
    // "Scan another tag" and leaving the result both end the session here.
    acceptingRef.current = false;
    abortRef.current?.abort();
    setPhase({ kind: "idle" });
    setManualToken("");
    setIntended(null);
    // With permission already held, go straight back to listening.
    void armIfPermitted();
  }, [armIfPermitted]);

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
                {phase.kind === "listening"
                  ? "Listening. Hold the back of the phone against the collar tag."
                  : "Press the button, then hold the back of the phone against the collar tag."}
              </p>
              <button
                type="button"
                onClick={() => void startScan(true)}
                disabled={phase.kind === "listening" || phase.kind === "resolving"}
                className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover shadow-resting mt-4 flex min-h-14 w-full items-center justify-center rounded-md px-4 text-[0.9375rem] font-medium transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.99] disabled:opacity-60"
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
        <SectionLabel id="scan-code">Enter tag ID</SectionLabel>
        <p className="text-text-muted text-sm leading-relaxed">
          {noNfc ? "Type the ID printed on the tag." : "Or type the ID printed on the tag."}
        </p>

        <form onSubmit={submitManual} className="mt-4 space-y-3">
          <div>
            <label htmlFor="manual-token" className="mb-1.5 block text-sm font-medium">
              Tag ID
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
              placeholder="e.g. CDO-000001"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby="manual-tag-help"
              className="border-border-strong bg-surface-raised min-h-12 w-full rounded-md border px-3.5 font-mono text-[0.9375rem] tracking-[0.06em]"
            />
            <p id="manual-tag-help" className="text-text-muted mt-2 text-xs">
              Enter 123 for CDO-000123.
            </p>
          </div>

          <button
            type="submit"
            disabled={!manualToken.trim() || phase.kind === "resolving"}
            className={`flex min-h-12 w-full items-center justify-center rounded-md px-4 text-sm font-medium transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.16,1,0.3,1)] active:scale-[0.99] disabled:opacity-60 ${
              // With no NFC this is the only way through, so it takes the
              // primary weight instead of sitting as a secondary control
              // beside an action that cannot run.
              noNfc
                ? "bg-primary-solid text-primary-fg hover:bg-primary-solid-hover shadow-resting"
                : "border-border-strong hover:bg-surface-sunken border"
            }`}
          >
            Look up
          </button>
        </form>

        {support === "unsupported" ? (
          <p className="border-border-base text-text-subtle mt-4 border-t pt-3 text-xs leading-relaxed">
            Tapping a tag needs Web NFC, in Chrome on Android. The tag ID works on any device.
          </p>
        ) : null}

        {/*
          Not the browser's fault, so not the browser's name. Chrome on Android
          hides NFC from any page that is not on a secure connection, and the
          sentence above would send somebody already holding Chrome to go and
          find Chrome.
        */}
        {support === "insecure" ? (
          <p className="border-border-base text-text-subtle mt-4 border-t pt-3 text-xs leading-relaxed">
            Tag scanning is switched off for this page because it is not on a secure connection.
            Chrome allows NFC only over <code>https</code> or on <code>localhost</code>. Open
            IdentiPet over <code>https</code>, or use the code above.
          </p>
        ) : null}
      </Card>

      {/* ---------------- Outcome ---------------- */}
      <ScanOutcome
        phase={phase}
        onReset={reset}
        canManageTags={canManageTags}
        canRegister={canRegister}
        intended={intended}
        onChoosePet={setIntended}
      />
      <Card>
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Recent lookups</h2>
          {lookups.length ? (
            <button
              type="button"
              className="text-primary min-h-11 px-2 text-sm hover:underline"
              onClick={() =>
                updateRecentActivity((storage) =>
                  clearRecentActivity(storage, { kind: "lookup", profileId }),
                )
              }
            >
              Clear
            </button>
          ) : null}
        </div>
        {lookups.length ? (
          <ul className="divide-border-base mt-2 divide-y text-sm">
            {lookups.map(({ label, at, result }, index) => (
              <li
                key={`${at}-${index}`}
                className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 py-1"
              >
                {label && normaliseTypedTagLabel(label) === label ? (
                  <button
                    type="button"
                    className="text-primary min-h-11 font-mono hover:underline"
                    disabled={phase.kind === "resolving"}
                    onClick={() => {
                      setManualToken(label);
                      void resolve(label, "typed");
                    }}
                  >
                    {label}
                  </button>
                ) : (
                  <span className={label ? "font-mono" : undefined}>{label ?? "NFC tag"}</span>
                )}
                <span>{lookupOutcomeWord(result)}</span>
                <time dateTime={new Date(at).toISOString()} className="text-text-muted text-xs">
                  {new Date(at).toLocaleString("en-PH", {
                    dateStyle: "medium",
                    timeStyle: "short",
                    timeZone: "Asia/Manila",
                  })}
                </time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-text-muted mt-2 text-sm">No recent lookups.</p>
        )}
      </Card>
    </div>
  );
}

function ScanOutcome({
  phase,
  onReset,
  canManageTags,
  canRegister,
  intended,
  onChoosePet,
}: {
  phase: ScanPhase;
  onReset: () => void;
  canManageTags: boolean;
  canRegister: boolean;
  intended: PetChoice | null;
  onChoosePet: (choice: PetChoice | null) => void;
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
        {canManageTags ? <BlankTagAssign onChoosePet={onChoosePet} /> : null}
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

          {phase.source === "nfc" ? (
            <p role="status" className="text-text-subtle mt-3 text-xs">
              Opening {pet.name}&rsquo;s profile…
            </p>
          ) : null}

          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Link
              href={`/pets/${pet.petId}`}
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover inline-flex min-h-11 items-center justify-center rounded-lg border border-transparent px-3.5 text-sm font-medium"
            >
              Open full profile
            </Link>
            <ResetButton onReset={onReset} label="Scan another" inRow />
          </div>
        </Outcome>
      );
    }

    case "unassigned":
      return (
        <StockTagOutcome
          label={resolution.label}
          awaitingVerification={resolution.awaitingVerification}
          payload={phase.payload}
          source={phase.source}
          canManageTags={canManageTags}
          intended={intended}
          onReset={onReset}
        />
      );

    case "unknown":
      return (
        <UnknownTagOutcome
          canReuse={canManageTags && phase.source === "nfc"}
          canRegister={canRegister}
          typed={phase.source === "typed"}
          onReset={onReset}
          onChoosePet={onChoosePet}
        />
      );

    case "inactive":
      return (
        <Outcome tone="warning" title="Tag is no longer active">
          <p>{resolution.detail}</p>
          <ResetButton onReset={onReset} />
        </Outcome>
      );

    case "malformed":
      /*
        A typed entry gets plain words. The resolver's detail describes the
        encoded token ("not a valid 128-bit token"), which is right for a chip
        that was read and meaningless to someone who mistyped a printed ID.
      */
      return phase.source === "typed" ? (
        <Outcome tone="danger" title="Not a tag ID">
          <p>
            That is not a tag ID. The ID is printed on the tag and looks like CDO-000123. Check it
            and try again.
          </p>
          <ResetButton onReset={onReset} />
        </Outcome>
      ) : (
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

/**
 * A tag carrying an IdentiPet-format code the register does not know.
 *
 * The first physical test produced exactly this: a tag written and confirmed
 * on a development server whose in-memory data was then reset. The chip kept
 * its code; nothing anywhere points at it. The web write refuses a tag that
 * already carries data, so without this the tag could only be erased with
 * another app.
 *
 * "Reuse this tag" numbers it as fresh stock and rewrites it. Offered only to
 * staff who manage tags, and only for a tag actually READ — a typed code says
 * nothing about what is on a chip. A tag from another system reads
 * "not issued by IdentiPet" (malformed), not unknown, and is never offered;
 * nor is a blank tag, which has its own flow.
 */
function UnknownTagOutcome({
  canReuse,
  canRegister,
  typed,
  onReset,
  onChoosePet,
}: {
  canReuse: boolean;
  /** Field Personnel cannot register, so they are sent to Veterinary Staff. */
  canRegister: boolean;
  /** Nothing was read, so "this tag is readable" would be untrue. */
  typed: boolean;
  onReset: () => void;
  onChoosePet: (choice: PetChoice | null) => void;
}) {
  const [reusing, setReusing] = useState(false);

  return (
    <div className="space-y-3">
      <Outcome tone="warning" title={typed ? "No tag has this ID" : "Tag not recognised"}>
        <p>
          {typed
            ? "No tag in IdentiPet has the ID you typed. Check it against the tag."
            : "This tag is readable but is not registered in IdentiPet."}{" "}
          {canRegister
            ? "If the animal is not yet registered, you can start a new registration draft."
            : "Not registered. Ask Veterinary Staff to register this pet."}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          {canReuse && !reusing ? (
            <button
              type="button"
              onClick={() => setReusing(true)}
              className="bg-primary-solid text-primary-fg hover:bg-primary-solid-hover rounded-lg px-3.5 py-2 text-sm font-medium"
            >
              Reuse this tag
            </button>
          ) : null}
          <ResetButton onReset={onReset} />
        </div>
      </Outcome>
      {reusing ? <BlankTagAssign allowOverwrite onChoosePet={onChoosePet} /> : null}
    </div>
  );
}

/**
 * A scanned stock tag: numbered, linked to no animal yet.
 *
 * When somebody who manages tags READS it — not types its code — and it is
 * still waiting to be confirmed, that read is the confirmation: the chip
 * really carries the code, so the tag becomes active and can be linked.
 *
 * If a registered pet was chosen for this tag while writing it, the same
 * confirmation links it; the server checks the choice names this very tag.
 */
function StockTagOutcome({
  label,
  awaitingVerification,
  payload,
  source,
  canManageTags,
  intended,
  onReset,
}: {
  label: string | null;
  awaitingVerification: boolean;
  payload: string;
  source: "nfc" | "typed";
  canManageTags: boolean;
  intended: PetChoice | null;
  onReset: () => void;
}) {
  const [confirmation, setConfirmation] = useState<{
    ok: boolean;
    message: string;
    pet: { id: string; name: string } | null;
  } | null>(null);
  const started = useRef(false);
  const confirms = canManageTags && source === "nfc" && awaitingVerification;

  useEffect(() => {
    // Once per read; React runs effects twice in development.
    if (!confirms || started.current) return;
    started.current = true;
    void confirmScannedStockTag(payload, intended ?? undefined).then((result) =>
      setConfirmation({
        ok: result.status === "success",
        message: result.message,
        pet:
          result.status === "success" && result.petId
            ? { id: result.petId, name: result.petName ?? "the pet" }
            : null,
      }),
    );
  }, [confirms, payload, intended]);

  const linkedPet = confirmation?.pet ?? null;

  return (
    <Outcome
      tone={linkedPet ? "success" : "warning"}
      title={label ? `Tag ${label}` : "Unlinked tag"}
    >
      {/*
        Said as a badge before anything else. A tag with an ID reads as a
        registered collar at a glance, and the one fact that matters here is
        whether an animal is behind it.
      */}
      <div className="mb-2">
        {linkedPet ? (
          <Badge tone="success">Assigned</Badge>
        ) : (
          <Badge tone="warning">Not assigned</Badge>
        )}
      </div>
      {linkedPet ? (
        <p>
          <Link href={`/pets/${linkedPet.id}`} className="text-primary font-medium hover:underline">
            Open {linkedPet.name}&rsquo;s record
          </Link>
        </p>
      ) : (
        <p>
          This tag is not linked to a pet yet.
          {canManageTags ? " Link it from the pet’s page, under Collar tag → Link a tag." : ""}
        </p>
      )}
      {confirms ? (
        <p
          role="status"
          className={
            confirmation
              ? confirmation.ok
                ? "text-success mt-2 font-medium"
                : "text-danger mt-2"
              : "mt-2"
          }
        >
          {confirmation ? confirmation.message : "Confirming the tag…"}
        </p>
      ) : null}
      {canManageTags && awaitingVerification && source === "typed" ? (
        <p className="mt-2">Scan the tag itself to confirm it was written.</p>
      ) : null}
      <ResetButton onReset={onReset} label="Scan another tag" />
    </Outcome>
  );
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

function ResetButton({
  onReset,
  label = "Try again",
  inRow = false,
}: {
  onReset: () => void;
  label?: string;
  /** Sitting in a row beside another action: no top margin of its own. */
  inRow?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onReset}
      className={`border-border-strong hover:bg-surface-sunken inline-flex min-h-11 items-center justify-center rounded-lg border px-3.5 text-sm font-medium ${
        inRow ? "" : "mt-3"
      }`}
    >
      {label}
    </button>
  );
}

/** Re-exported so the tag-issuing screen (Chunk 15) shares one payload format. */
export { formatTagPayload };
