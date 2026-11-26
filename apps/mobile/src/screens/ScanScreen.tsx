import { useCallback, useEffect, useRef, useState } from "react";
import { Linking, View } from "react-native";
import { Text } from "../components/text";
import {
  STANDING_LABELS,
  performanceOutcomeFor,
  type PerformanceAttempt,
  type PerformanceStatus,
  type UserRole,
} from "@identipet/domain";
import { afterPaint, beginAttempt, complete, handOver, lookupTiming } from "../perf";
import {
  Banner,
  Button,
  Card,
  CardTitle,
  Field,
  Hint,
  PageHeader,
  useStyles,
} from "../components/ui";
import {
  confirmWrittenTag,
  fetchHouseholdLocation,
  fetchOwner,
  fetchPet,
  resolveTag,
  type ScanRequestOutcome,
} from "../api";
import { cancelRead, checkNfc, readTagPayload, type NfcAvailability } from "../nfc";
import { viewerCan } from "../auth";
import { formatCoordinate, openDirectionsUrl } from "../location-link";
import { useSession } from "../use-session";
import { TagAssign } from "../components/tag-assign";
import { canRewriteResolution } from "../tag-assign-stage";
import { SyncBadge } from "../components/sync-badge";
import { useOutboxSnapshot } from "../local-records";
import { useReachable } from "../connectivity";
import { save } from "../outbox";
import { tokenDigest } from "../scan-digest";
import { NFC_READ, isPrintedId, normaliseTagId, rememberRecent } from "../recents";
import { RecentChips } from "../components/search-start";
import { confirmOfflineTagByPayload, currentLabel } from "../offline-tags";
import { StockTagLink } from "../components/stock-tag-link";
import { IdentifiedLater } from "../components/identified-later";
import {
  identifyLabelOffline,
  identifyOffline,
  planOfflineScanBanners,
  refreshOfflineRegister,
  type OfflineIdentification,
} from "../offline-register";
import { describeOffline, UNKNOWN_TAG_FIELD_MESSAGE } from "../field-access-copy";
import { randomUUID } from "expo-crypto";
import { useTheme } from "../use-theme";

export { describeOffline, UNKNOWN_TAG_FIELD_MESSAGE };

/**
 * The sheet iOS shows over the scan, and the line Android shows in its prompt.
 *
 * Written for somebody standing at a door with an animal in front of them, not
 * for a developer: it says what to do with the phone, not what the app is doing.
 */
const NFC_PROMPT = "Hold the top of your phone against the collar tag.";

type KnownHousehold = {
  ownerId: string;
  fullName: string;
  contactNumber: string | null;
  address: string | null;
  barangayName: string | null;
  coordinates: { latitude: number; longitude: number } | null;
};

export function ScanScreen({
  baseUrl,
  role,
  onOpenPet,
  onOpenOwner,
  onScanLogged,
}: {
  baseUrl: string;
  role: UserRole;
  /** Opens the pet's record over this tab — what the console does after a tap. */
  onOpenPet: (petId: string) => void;
  /** Opens the household record for a looked-up pet. */
  onOpenOwner?: (ownerId: string) => void;
  /** A scan log was saved on the phone: send it when there is signal. */
  onScanLogged?: () => void;
}) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ScanRequestOutcome | null>(null);
  const [knownHousehold, setKnownHousehold] = useState<KnownHousehold | null>(null);
  const [householdChecked, setHouseholdChecked] = useState(false);
  /** What this phone's saved register said about a tag tapped with no signal. */
  const [offlineFound, setOfflineFound] = useState<OfflineIdentification | null>(null);

  /*
    Availability is established by asking the native module, once.

    There is no reliable way to ask "am I running in Expo Go", and no static
    fact to branch on — the same JavaScript runs in a development build where
    NFC works and in Expo Go where the native module is not there at all. So
    the module is CALLED and the failure is caught, which is the same shape as
    the web app's `NDEFReader in window` check.

    `null` while the question is outstanding, so the screen renders nothing
    about NFC rather than flashing "not available" and then correcting itself.
  */
  const [nfc, setNfc] = useState<NfcAvailability | null>(null);
  const [scanning, setScanning] = useState(false);
  const [nfcNote, setNfcNote] = useState<string | null>(null);
  /** The ID of a tag numbered on this phone that a tap just confirmed. */
  const [confirmedTag, setConfirmedTag] = useState<string | null>(null);

  /*
    A blank tag is its own outcome, not a failure.

    It is how a tag arrives from the supplier, so the useful response is to
    offer to assign it rather than to report that nothing could be read.
  */
  const [blank, setBlank] = useState(false);
  /** Exact unrecognised chip payload the staff member chose to rewrite. */
  const [rewritePayload, setRewritePayload] = useState<string | null>(null);
  /** The payload of the last tag actually READ, for confirming a stock tag. */
  const [scanned, setScanned] = useState<string | null>(null);
  /** Whether the shown result came from a typed code, which reads nothing. */
  const [typed, setTyped] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const { session, scope: staffScope, token } = useSession();
  /** Moves when a lookup is remembered, so the recent list rereads. */
  const [recentKey, setRecentKey] = useState(0);
  const online = useReachable();
  /** The durable scan log for an offline tap, kept apart from identification. */
  const [scanLog, setScanLog] = useState<
    { kind: "saved"; eventId: string } | { kind: "not_saved" } | null
  >(null);
  const outbox = useOutboxSnapshot();
  const logItem =
    scanLog?.kind === "saved"
      ? outbox?.items.find((i) => i.operation.clientOperationId === scanLog.eventId)
      : undefined;
  const canManageTags = viewerCan(session, role, "manage_tags");
  const canRegister = viewerCan(session, role, "register_records");
  const canAssign = canManageTags && canRegister;
  const canSeeExactLocation = viewerCan(session, role, "view_exact_location");

  useEffect(() => {
    if (outcome?.kind !== "resolved" || outcome.resolution.result !== "known") {
      setKnownHousehold(null);
      setHouseholdChecked(false);
      return;
    }

    const pet = outcome.resolution.pet;
    let cancelled = false;
    setKnownHousehold(null);
    setHouseholdChecked(false);

    void (async () => {
      try {
        const identity = { baseUrl, role, accessToken: await token(baseUrl) };
        const petRes = await fetchPet(pet.petId, identity);
        if (cancelled) return;
        if (petRes.kind !== "ok") {
          setHouseholdChecked(true);
          return;
        }
        const ownerId = petRes.data.ownerId;
        const [ownerRes, locRes] = await Promise.all([
          fetchOwner(ownerId, identity),
          canSeeExactLocation ? fetchHouseholdLocation(ownerId, identity) : Promise.resolve(null),
        ]);
        if (cancelled) return;
        const ownerData = ownerRes.kind === "ok" ? ownerRes.data : null;
        setKnownHousehold({
          ownerId,
          fullName: ownerData?.name ?? pet.owner?.fullName ?? petRes.data.ownerName,
          contactNumber: ownerData?.contactNumber ?? pet.owner?.contactNumber ?? null,
          address: ownerData?.address ?? null,
          barangayName: ownerData?.barangayName ?? pet.owner?.barangayName ?? null,
          coordinates: locRes && locRes.kind === "ok" ? locRes.data : null,
        });
        setHouseholdChecked(true);
      } catch {
        if (!cancelled) setHouseholdChecked(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [outcome, baseUrl, role, token, canSeeExactLocation]);

  useEffect(() => {
    let live = true;
    void checkNfc().then((state) => {
      if (live) setNfc(state);
    });
    return () => {
      live = false;
    };
  }, []);

  /*
    Close any open session when this screen goes away.

    A session left open holds the NFC radio in reader mode for as long as the
    app lives, and on iOS leaves the system sheet on screen with nothing to
    dismiss it. Tab switching unmounts this screen, so without it the first
    scan somebody abandons keeps the radio awake for the rest of the shift.
  */
  useEffect(() => {
    return () => {
      void cancelRead();
    };
  }, []);

  /*
    Performance testing (off unless switched on in Settings). An answer shown
    on this screen closes its attempt once it has been drawn; a known collar
    hands the attempt on to the pet's record, which closes it there.
  */
  const awaitingPaint = useRef<{
    attempt: PerformanceAttempt;
    status: PerformanceStatus;
    errorCode: string | null;
  } | null>(null);
  useEffect(() => {
    const waiting = awaitingPaint.current;
    if (!waiting || !outcome) return;
    awaitingPaint.current = null;
    afterPaint(() => complete(waiting.attempt, waiting.status, waiting.errorCode));
  }, [outcome]);

  const look = useCallback(
    async (payload: string, source: "nfc" | "code", nfcWaitMs: number | null = null) => {
      // The user's action: the collar was just read, or the code submitted.
      const attempt = beginAttempt(source === "nfc" ? "scan_nfc" : "lookup_typed");
      attempt?.setNfcWait(nfcWaitMs);
      setBusy(true);
      setOutcome(null);
      setKnownHousehold(null);
      setHouseholdChecked(false);
      setRewritePayload(null);
      setScanLog(null);
      setOfflineFound(null);
      /*
        A tapped collar gets its event id BEFORE the lookup. If the lookup
        never answers, the scan log saved below reuses it, so a request that
        did reach the server and the log sent later are one scan, not two.
        Typed lookups are not scan events and are not logged.
      */
      const capturedAt = Date.now();
      const eventId = source === "nfc" && staffScope ? randomUUID() : undefined;
      try {
        const accessToken = await token(baseUrl);
        const result = await resolveTag(payload, {
          baseUrl,
          role,
          accessToken,
          timing: lookupTiming(attempt),
          clientEventId: eventId,
        });

        /*
          No answer from the server: identification is unavailable, and the
          scan itself is saved as a log with no tag identifier and no animal —
          the officer is told "Scan saved locally" only once that write is
          durable. A tag this phone could not even parse is logged as
          malformed, and only while offline (online it is reported at once).
        */
        /*
          A 5xx counts as no answer too: the server may or may not have
          recorded the scan, and the log reuses this event id, so the server
          reconciles the two into one scan either way.
        */
        const unreachable =
          result.kind === "offline" || (result.kind === "server_error" && result.status >= 500);
        const malformedOffline =
          !online && result.kind === "resolved" && result.resolution.result === "malformed";
        if (eventId && staffScope && (unreachable || malformedOffline)) {
          try {
            /*
              An unresolved scan carries the tag's fingerprint (never its code)
              so the server can identify it when the log arrives; see
              scan-digest.ts. A malformed read has nothing to identify.
            */
            const digest = unreachable ? await tokenDigest(payload).catch(() => null) : null;
            await save(
              {
                entity: "scan_event",
                payload: unreachable
                  ? {
                      method: "nfc",
                      outcome: "unresolved_offline",
                      ...(digest ? { tokenDigest: digest } : {}),
                    }
                  : { method: "nfc", outcome: "malformed" },
              },
              { scope: staffScope, clientOperationId: eventId, capturedAt },
            );
            setScanLog({ kind: "saved", eventId });
            onScanLogged?.();
          } catch {
            setScanLog({ kind: "not_saved" });
          }
        }
        /*
          No signal: identify the collar from this phone's saved register.
          The tag's digest is compared with the digests the office sent; the
          code itself is never stored. The scan is still logged above and is
          identified again by the office when it arrives.
        */
        let openOffline: string | null = null;
        let foundOffline: OfflineIdentification | null = null;
        if (unreachable && staffScope) {
          if (source === "nfc") {
            const digest = await tokenDigest(payload).catch(() => null);
            foundOffline = digest
              ? await identifyOffline(staffScope, digest).catch(() => null)
              : null;
            if (foundOffline?.resolution.result === "known") {
              openOffline = foundOffline.resolution.pet.petId;
            }
          } else {
            foundOffline = await identifyLabelOffline(staffScope, payload).catch(() => null);
            if (!foundOffline) {
              const digest = await tokenDigest(payload).catch(() => null);
              foundOffline = digest
                ? await identifyOffline(staffScope, digest).catch(() => null)
                : null;
            }
          }
          setOfflineFound(foundOffline);
        }
        if (attempt) {
          if (
            source === "nfc" &&
            result.kind === "resolved" &&
            result.resolution.result === "known"
          ) {
            handOver(result.resolution.pet.petId, attempt);
          } else {
            awaitingPaint.current = {
              attempt,
              ...(result.kind === "resolved"
                ? performanceOutcomeFor(result.resolution.result)
                : result.kind === "offline"
                  ? { status: "failed_offline" as const, errorCode: null }
                  : result.kind === "signed_out"
                    ? { status: "refused" as const, errorCode: "signed_out" }
                    : {
                        status: "failed_error" as const,
                        errorCode: "status" in result ? `http_${result.status}` : "server_error",
                      }),
            };
          }
        }
        setOutcome(result);
        setTyped(source === "code");
        /*
          A typed lookup is remembered (the printed ID and what it found) so it
          can be run again with one tap. A tap of a collar is remembered by its
          outcome and time only — its code is never kept — unless the server
          named the printed ID (a stock tag), which then stands in for it.
        */
        const remembered =
          source === "code"
            ? isPrintedId(payload)
              ? payload
              : null
            : result.kind === "resolved" && result.resolution.result === "unassigned"
              ? (result.resolution.label ?? NFC_READ)
              : NFC_READ;
        if (remembered) {
          void rememberRecent(staffScope, "lookup", {
            text: remembered,
            outcome:
              foundOffline && foundOffline.resolution.result !== "unknown"
                ? lookupOutcome({ kind: "resolved", resolution: foundOffline.resolution })
                : lookupOutcome(result),
          }).then(() => setRecentKey((n) => n + 1));
        }
        /*
          Kept so an unconfirmed stock tag can be confirmed from the result.
          Only a READ payload counts — the confirmation is the proof that a
          chip carries the code, and a typed one proves only that somebody has
          it. See the unassigned branch below.
        */
        setScanned(source === "nfc" ? payload : null);

        /*
          A tapped collar goes straight to the animal's profile, as the
          console's scan page does (`router.push` to the pet on an NFC "known").
          The person is standing in front of the animal; the profile is what
          they tapped for. A TYPED code stays on the result, with a button to
          open it, again matching the console.
        */
        if (
          source === "nfc" &&
          result.kind === "resolved" &&
          result.resolution.result === "known"
        ) {
          onOpenPet(result.resolution.pet.petId);
        } else if (openOffline) {
          onOpenPet(openOffline);
        }
      } finally {
        setBusy(false);
      }
    },
    [baseUrl, role, token, onOpenPet, online, staffScope, onScanLogged],
  );

  /**
   * Confirm a stock tag that was written but never read back.
   *
   * The console offers this on the same result card. Without it the app could
   * write a tag and never make it active, and the screen told staff to go to a
   * browser for a step the phone had just done the hard half of.
   */
  async function confirmStockTag() {
    if (!scanned || confirming) return;
    setConfirming(true);
    setNfcNote(null);
    try {
      const accessToken = await token(baseUrl);
      const result = await confirmWrittenTag(scanned, { baseUrl, role, accessToken });
      if (result.kind === "confirmed") setConfirmed(result.message);
      else setNfcNote(result.message);
    } finally {
      setConfirming(false);
    }
  }

  async function lookUp(typedOverride?: string) {
    const typedCode = (typedOverride ?? code).trim();
    if (!typedCode || busy) return;
    // The printed tag ID (CDO-000001), and "123" read as CDO-000123; the
    // server also still accepts a tag code.
    const id = normaliseTagId(typedCode);
    setCode(id);
    await look(id, "code");
  }

  async function scan() {
    if (scanning || busy) return;

    setScanning(true);
    setNfcNote(null);
    setConfirmedTag(null);
    setOutcome(null);
    setBlank(false);
    setRewritePayload(null);
    setOfflineFound(null);

    // Pressing Scan to the tag being read: the NFC wait, for performance timing.
    const pressedAt = performance.now();
    try {
      const result = await readTagPayload(NFC_PROMPT);

      if (result.kind === "read") {
        // A tag this phone numbered and wrote: this tap is its read-back.
        const mine = session
          ? await confirmOfflineTagByPayload(result.payload, {
              profileId: session.profileId,
              baseUrl,
            })
          : null;
        if (mine) {
          setConfirmedTag(currentLabel(mine));
          onScanLogged?.();
          return;
        }
        /*
          Straight to the same lookup the typed code uses. The payload is not
          parsed here: `/api/scan/resolve` decides what a token means, and a
          client that pre-judged it would either refuse a tag the server would
          have accepted or quietly rewrite one into something else.
        */
        await look(result.payload, "nfc", performance.now() - pressedAt);
        return;
      }

      if (result.kind === "empty") {
        /*
          Blank, which is not a fault. Staff with registration + tag-management
          permissions are offered the assignment flow below; anybody else gets
          the plain statement.
        */
        if (canAssign) {
          setBlank(true);
        } else {
          setBlank(false);
          setNfcNote(
            !canRegister
              ? "This tag is blank and not registered. Ask Veterinary Staff to register or assign it."
              : "This tag is blank. It has not been assigned to an animal yet.",
          );
        }
      } else if (result.kind === "error") {
        setNfcNote(result.message);
      }
      // A cancellation says nothing. The person who pressed Cancel knows.
    } finally {
      setScanning(false);
    }
  }

  /*
    What a lookup found, shown under the control that started it: a collar tap
    under "Scan a tag", a typed ID under "Look up". Shown at the bottom of the
    page for both, an NFC result landed below the fold while the person was
    still holding the phone to the collar, so the tap looked like it did nothing.
  */
  async function refreshAfterStockLink(linkedLabel: string) {
    try {
      const accessToken = await token(baseUrl);
      const refreshed = await resolveTag(scanned ?? linkedLabel, {
        baseUrl,
        role,
        accessToken,
      });
      if (refreshed.kind === "resolved") {
        setConfirmed(null);
        setOutcome(refreshed);
      }
      if (staffScope && accessToken) {
        void refreshOfflineRegister(
          staffScope,
          { baseUrl, role, accessToken },
          { force: true },
        ).catch(() => undefined);
      }
    } catch {
      // Keep the existing card state if refreshing fails.
    }
  }

  const bannerPlan = planOfflineScanBanners(
    offlineFound,
    scanLog?.kind ?? null,
    outcome?.kind ?? null,
  );
  const identifiedOffline = bannerPlan.showIdentified;
  const suppressServerError = bannerPlan.suppressServerError;

  const results = (
    <>
      {identifiedOffline && offlineFound ? (
        <Banner
          tone={offlineFound.resolution.result === "known" ? "ok" : "info"}
          title="Checked on this phone (no signal)"
        >
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            {describeOffline(offlineFound, canRegister)}
          </Text>
          {offlineFound.resolution.result === "known" ? (
            <Button
              label={`Open ${offlineFound.resolution.pet.name}`}
              variant="secondary"
              onPress={() =>
                offlineFound.resolution.result === "known" &&
                onOpenPet(offlineFound.resolution.pet.petId)
              }
            />
          ) : null}
          {scanLog?.kind === "saved" ? (
            <>
              <Text style={{ fontSize: 12, lineHeight: 18 }}>
                Scan queued on this phone to record with the office when there is signal.
              </Text>
              {logItem ? (
                <SyncBadge state={logItem.state} needsAttention={Boolean(logItem.needsAttention)} />
              ) : null}
              {logItem?.identification ? (
                <IdentifiedLater
                  resolution={logItem.identification}
                  onOpenPet={onOpenPet}
                  canRegister={canRegister}
                />
              ) : null}
            </>
          ) : null}
        </Banner>
      ) : null}

      {scanLog?.kind === "not_saved" ? (
        <Banner tone="bad" title="Scan not saved">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            The register could not be reached and this phone could not save a log of the scan. Scan
            the tag again.
          </Text>
        </Banner>
      ) : !identifiedOffline && scanLog?.kind === "saved" ? (
        <Banner
          tone="info"
          title={
            offlineFound
              ? !canRegister
                ? "Not registered"
                : "Not in this phone's saved register"
              : "Identification unavailable offline"
          }
        >
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            {offlineFound
              ? `${describeOffline(offlineFound, canRegister)} Scan saved locally.`
              : "Scan saved locally. The register could not be reached and no offline register is saved on this phone yet; the office will check the scan when there is signal."}
          </Text>
          {logItem ? (
            <SyncBadge state={logItem.state} needsAttention={Boolean(logItem.needsAttention)} />
          ) : null}
          {logItem?.identification ? (
            <IdentifiedLater
              resolution={logItem.identification}
              onOpenPet={onOpenPet}
              canRegister={canRegister}
            />
          ) : null}
        </Banner>
      ) : !identifiedOffline && offlineFound ? (
        <Banner
          tone="warn"
          title={!canRegister ? "Not registered" : "Not in this phone's saved register"}
        >
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            {describeOffline(offlineFound, canRegister)}
          </Text>
        </Banner>
      ) : null}

      <Outcome
        outcome={rewritePayload || suppressServerError ? null : outcome}
        typed={typed}
        canRegister={canRegister}
        knownHousehold={knownHousehold}
        householdChecked={householdChecked}
        onOpenPet={onOpenPet}
        onOpenOwner={onOpenOwner}
        onConfirm={canAssign && scanned ? () => void confirmStockTag() : null}
        onRewrite={
          canAssign &&
          !typed &&
          scanned &&
          outcome?.kind === "resolved" &&
          canRewriteResolution(outcome.resolution.result)
            ? () => setRewritePayload(scanned)
            : null
        }
        confirming={confirming}
        confirmed={confirmed}
        link={
          canAssign && (scanned || (typed && outcome?.kind === "resolved"))
            ? {
                baseUrl,
                role,
                onLinked: (_pet, linkedLabel) => void refreshAfterStockLink(linkedLabel),
              }
            : null
        }
      />
    </>
  );

  return (
    <View style={{ gap: 16 }}>
      <PageHeader title="Scan a collar tag">
        Identify a registered pet by tapping its NTAG215 collar tag, or by entering the ID printed
        on it.
      </PageHeader>

      {/*
        The card is ALWAYS here, in one of four states.

        It used to render only where NFC could work, on the argument that a
        permanent notice about a limitation, sitting above the control that
        does work, makes the ordinary case look like a fault. That argument
        holds on the web, where the browser either supports Web NFC or does
        not and the user can do nothing about either.

        It does not hold here. In Expo Go the radio is unreachable because the
        native module is not in that host — a fact about how the app was
        launched, not about the phone, and one the person holding it can
        change by installing the built app. Rendering nothing told them the
        feature did not exist; the screen simply had no tap-to-scan on it
        beside a web app that did, which is how it was reported.
      */}
      <Card>
        <CardTitle>Tap the collar tag</CardTitle>

        {nfc === null ? (
          <Hint>Checking whether this phone can read collar tags…</Hint>
        ) : nfc === "unsupported" ? (
          <>
            <Hint>This phone cannot read tags. Enter the tag code below instead.</Hint>
          </>
        ) : nfc === "disabled" ? (
          <Hint>
            NFC is switched off. Turn it on in your phone&apos;s settings, then come back to this
            screen.
            {/*
              Deliberately no button. Android cannot be asked to enable NFC
              from inside an app, so a control here could only ever fail — and
              a button that never works is worse than no button.
            */}
          </Hint>
        ) : (
          <>
            <Hint>Hold the top of the phone flat against the tag.</Hint>

            {scanning ? (
              <>
                <Banner tone="info" title="Waiting for a tag">
                  <Text style={{ fontSize: 13, lineHeight: 19 }}>{NFC_PROMPT}</Text>
                </Banner>
                <Button label="Cancel" variant="secondary" onPress={() => void cancelRead()} />
              </>
            ) : (
              <Button label="Scan a tag" icon="nfc" onPress={() => void scan()} disabled={busy} />
            )}
          </>
        )}

        {confirmedTag ? (
          <Banner tone="ok" title={`Tag ${confirmedTag} confirmed`}>
            <Text style={{ fontSize: 13, lineHeight: 19 }}>
              This tag was numbered on this phone, and this tap read it back. It is sent with the
              numbering when the phone has a signal; link it to an animal from Tag storage.
            </Text>
          </Banner>
        ) : null}

        {nfcNote ? (
          <Banner tone="warn" title="Nothing was read">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{nfcNote}</Text>
          </Banner>
        ) : null}
        {!typed ? results : null}
      </Card>

      {/*
        The assignment flow, only where it can be honoured. The server checks
        `manage_tags` on both endpoints it uses — this decides what to offer.
      */}
      {(blank || rewritePayload) && canAssign ? (
        <TagAssign
          key={rewritePayload ?? "blank"}
          baseUrl={baseUrl}
          role={role}
          overwritePayload={rewritePayload}
          onOfflineConfirmed={() => onScanLogged?.()}
          onDone={() => {
            setBlank(false);
            setRewritePayload(null);
            setOutcome(null);
            setScanned(null);
          }}
        />
      ) : null}

      <Card>
        <CardTitle>{nfc === "ready" ? "Or enter the tag ID" : "Enter the tag ID"}</CardTitle>
        <Hint>The ID printed on the tag. A number on its own is read as CDO-000123.</Hint>
        <RecentChips
          scope={staffScope}
          kind="lookup"
          title="Recent lookups"
          emptyText="No recent lookups."
          refreshKey={recentKey}
          showWhen
          // A collar tap with no ID cannot be run again from here; tap the collar.
          onPick={(entry) => {
            if (isPrintedId(entry.text)) void lookUp(entry.text);
          }}
        />

        <Field
          label="Tag ID"
          value={code}
          onChangeText={setCode}
          placeholder="e.g. CDO-000001"
          autoCapitalize="none"
        />

        <Button
          label="Look up"
          onPress={() => void lookUp()}
          busy={busy}
          disabled={!code.trim() || scanning}
        />

        {typed ? results : null}
      </Card>
    </View>
  );
}

function Outcome({
  outcome,
  typed,
  canRegister,
  knownHousehold,
  householdChecked,
  onOpenPet,
  onOpenOwner,
  onConfirm,
  onRewrite,
  confirming,
  confirmed,
  link,
}: {
  outcome: ScanRequestOutcome | null;
  typed: boolean;
  canRegister: boolean;
  knownHousehold: KnownHousehold | null;
  householdChecked: boolean;
  onOpenPet: (petId: string) => void;
  onOpenOwner?: (ownerId: string) => void;
  /** Null unless a chip was READ and this person may manage tags. */
  onConfirm: (() => void) | null;
  /** Null unless an unrecognised chip was READ and this person may manage tags. */
  onRewrite: (() => void) | null;
  confirming: boolean;
  confirmed: string | null;
  /** Null unless this person may manage tags on an unassigned stock result. */
  link: {
    baseUrl: string;
    role: UserRole;
    onLinked?: (
      pet: { id: string; name: string; species: string; ownerName: string; hasLiveTag: boolean },
      label: string,
    ) => void;
  } | null;
}) {
  const styles = useStyles();
  const theme = useTheme();
  if (!outcome) return null;

  if (outcome.kind === "offline") {
    return (
      <Banner tone="warn" title="Cannot reach the server">
        <Text style={styles.bodyText}>{outcome.message}</Text>
      </Banner>
    );
  }

  /*
    Signed out is a warning, not a failure, and it names the remedy.

    It used to render as "Server error: No session." — the server's own phrase
    under the heading for something being broken. Nothing is broken: the
    session ended, which happens when it is revoked or an administrator closes
    the account mid-shift, and the person needs the Settings tab rather than a
    fault report.
  */
  if (outcome.kind === "signed_out") {
    return (
      <Banner tone="warn" title="Signed out">
        <Text style={styles.bodyText}>{outcome.message}</Text>
      </Banner>
    );
  }

  if (outcome.kind === "server_error") {
    return (
      <Banner tone="bad" title="Server error">
        <Text style={styles.bodyText}>{outcome.message}</Text>
      </Banner>
    );
  }

  const r = outcome.resolution;

  switch (r.result) {
    case "known": {
      const ownerName = knownHousehold?.fullName ?? r.pet.owner?.fullName ?? null;
      const contactLine = [
        knownHousehold?.contactNumber ?? r.pet.owner?.contactNumber,
        knownHousehold?.address,
        knownHousehold?.barangayName ?? r.pet.owner?.barangayName,
      ]
        .filter(Boolean)
        .join(" · ");
      const coordinates = knownHousehold?.coordinates ?? null;
      return (
        <Banner tone="ok" title={r.pet.name}>
          <Text style={styles.bodyText}>
            {[r.pet.species, r.pet.breed, r.pet.color].filter(Boolean).join(" · ")}
          </Text>
          <Text style={{ fontWeight: "600", color: theme.color.text }}>
            Vaccination: {STANDING_LABELS[r.pet.vaccinationStanding]}
          </Text>
          {r.pet.distinguishingMarks ? (
            <Text style={styles.bodyText}>Markings: {r.pet.distinguishingMarks}</Text>
          ) : null}

          {ownerName ? (
            <View style={{ marginTop: 8, gap: 2 }}>
              <Text style={{ fontWeight: "600", color: theme.color.text }}>{ownerName}</Text>
              {contactLine ? <Text style={styles.bodyText}>{contactLine}</Text> : null}
              {coordinates ? (
                <Text style={styles.bodyText}>
                  Location: {formatCoordinate(coordinates.latitude)},{" "}
                  {formatCoordinate(coordinates.longitude)}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text style={{ fontSize: 12, color: theme.color.textSubtle, marginTop: 8 }}>
              {householdChecked
                ? "Household details could not be loaded here."
                : "Loading household details…"}
            </Text>
          )}

          <View style={{ marginTop: 12, gap: 8 }}>
            <Button label="Open pet profile" onPress={() => onOpenPet(r.pet.petId)} />
            {coordinates ? (
              <Button
                label="Directions"
                icon="map"
                variant="secondary"
                onPress={() =>
                  void Linking.openURL(
                    openDirectionsUrl(coordinates.latitude, coordinates.longitude),
                  )
                }
              />
            ) : null}
            {knownHousehold && onOpenOwner ? (
              <Button
                label="Open household record"
                variant="secondary"
                onPress={() => onOpenOwner(knownHousehold.ownerId)}
              />
            ) : null}
          </View>
        </Banner>
      );
    }

    case "unknown":
      return (
        <Banner
          tone="warn"
          title={
            !canRegister ? "Not registered" : typed ? "No tag has this ID" : "Tag not recognised"
          }
        >
          <Text style={styles.bodyText}>
            {!canRegister
              ? UNKNOWN_TAG_FIELD_MESSAGE
              : typed
                ? "No tag in IdentiPet has the ID you typed. Check it against the tag."
                : onRewrite
                  ? "This tag is not registered in IdentiPet. You can rewrite it as a new IdentiPet tag."
                  : "This tag is readable but is not registered in IdentiPet."}
          </Text>
          {onRewrite ? (
            <View style={{ marginTop: 10 }}>
              <Button label="Rewrite this tag" icon="nfc" onPress={onRewrite} />
            </View>
          ) : null}
        </Banner>
      );

    case "inactive":
      return (
        <Banner tone="warn" title="Tag is no longer active">
          <Text style={styles.bodyText}>{r.detail}</Text>
        </Banner>
      );

    case "malformed":
      return (
        // The resolver's detail describes the encoded token; a mistyped ID needs plain words.
        <Banner tone="bad" title={typed ? "Not a tag ID" : "Unreadable tag"}>
          <Text style={styles.bodyText}>
            {typed
              ? "That is not a tag ID. The ID is printed on the tag and looks like CDO-000123."
              : onRewrite
                ? `${r.detail} You can rewrite it as a new IdentiPet tag.`
                : r.detail}
          </Text>
          {onRewrite ? (
            <View style={{ marginTop: 10 }}>
              <Button label="Rewrite this tag" icon="nfc" onPress={onRewrite} />
            </View>
          ) : null}
        </Banner>
      );

    case "unassigned":
      return (
        <Banner
          tone={confirmed ? "ok" : "warn"}
          title={r.label ? `${r.label} · Not assigned` : "Not assigned"}
        >
          <Text style={styles.bodyText}>
            {confirmed ??
              (r.awaitingVerification
                ? "This tag was written but never read back, so it is not active yet."
                : "This tag is confirmed but not linked to a pet yet.")}
          </Text>

          {/*
            Confirming is the step that makes a written tag active, and the
            console offers it on this same card. Only after a READ: a typed
            code proves somebody has it, not that a collar carries it.
          */}
          {!confirmed && r.awaitingVerification && onConfirm ? (
            <View style={{ marginTop: 10 }}>
              <Button label="Confirm this tag" onPress={onConfirm} busy={confirming} />
            </View>
          ) : null}

          {/* What Tag storage tells people to come here for. */}
          {!r.awaitingVerification && r.label && link ? (
            <StockTagLink
              label={r.label}
              baseUrl={link.baseUrl}
              role={link.role}
              onLinked={link.onLinked}
            />
          ) : null}
        </Banner>
      );

    case "unauthorized":
      return (
        <Banner tone="bad" title="Not permitted">
          <Text style={styles.bodyText}>Your account is not permitted to resolve tags.</Text>
        </Banner>
      );

    case "rate_limited":
      return (
        <Banner tone="bad" title="Too many scans">
          <Text style={styles.bodyText}>Wait {r.retryAfterSeconds} seconds and try again.</Text>
        </Banner>
      );

    default: {
      /*
        A scan outcome this build does not know about.

        Two halves, and both are needed.

        COMPILE TIME: assigning the narrowed value to `never` means adding a
        result to `ScanResult` without a case here is a type error. It was not
        one — checked by adding a seventh outcome and running `tsc`, which
        passed cleanly on this app while failing in two places on the web one,
        where `Record<ScanResult, string>` maps force the same thing. So the
        field app would have shipped a new outcome as an officer scanning a
        collar at a gate and seeing nothing at all: no banner, no error, an
        empty result.

        RUN TIME: it still renders something rather than throwing. A field app
        that crashes at a doorstep is worse than one that admits it is behind,
        and this branch is only reachable when a server is ahead of the
        handset — which is exactly the moment somebody is standing outside
        with an animal.
      */
      const unhandled: never = r;
      void unhandled;

      return (
        <Banner tone="bad" title="Unrecognised result">
          <Text style={styles.bodyText}>
            The office sent a result this app does not know how to show. It needs updating.
          </Text>
        </Banner>
      );
    }
  }
}

/**
 * One word or phrase for what a lookup found, for the recent list. Never the
 * animal's name: the history keeps the printed ID, the time and this only.
 */
function lookupOutcome(result: ScanRequestOutcome): string {
  if (result.kind === "offline") return "no connection";
  if (result.kind === "signed_out") return "signed out";
  if (result.kind === "server_error") return "server error";
  switch (result.resolution.result) {
    case "known":
      return "known";
    case "unknown":
      return "no such tag";
    case "inactive":
      return "inactive";
    case "unassigned":
      return "in storage";
    case "malformed":
      return "not a tag ID";
    // The console's words for the same answers (apps/web recent-activity.ts).
    case "unauthorized":
      return "signed out";
    case "rate_limited":
      return "rate limited";
  }
}
