import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { STANDING_LABELS, type UserRole } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Field, Hint, useStyles } from "../components/ui";
import { resolveTag, type ScanRequestOutcome } from "../api";
import { cancelRead, checkNfc, readTagPayload, type NfcAvailability } from "../nfc";
import { sessionCan } from "../auth";
import { useSession } from "../use-session";
import { TagAssign } from "../components/tag-assign";
import { useTheme } from "../use-theme";

/**
 * The sheet iOS shows over the scan, and the line Android shows in its prompt.
 *
 * Written for somebody standing at a door with an animal in front of them, not
 * for a developer: it says what to do with the phone, not what the app is doing.
 */
const NFC_PROMPT = "Hold the top of your phone against the collar tag.";

export function ScanScreen({ baseUrl, role }: { baseUrl: string; role: UserRole }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<ScanRequestOutcome | null>(null);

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

  /*
    A blank tag is its own outcome, not a failure.

    It is how a tag arrives from the supplier, so the useful response is to
    offer to assign it rather than to report that nothing could be read.
  */
  const [blank, setBlank] = useState(false);
  const { session, token } = useSession();
  const canAssign = sessionCan(session, "manage_tags");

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

  const look = useCallback(
    async (payload: string) => {
      setBusy(true);
      setOutcome(null);
      try {
        const accessToken = await token(baseUrl);
        setOutcome(await resolveTag(payload, { baseUrl, role, accessToken }));
      } finally {
        setBusy(false);
      }
    },
    [baseUrl, role, token],
  );

  async function lookUp() {
    if (!code.trim() || busy) return;
    await look(code);
  }

  async function scan() {
    if (scanning || busy) return;

    setScanning(true);
    setNfcNote(null);
    setOutcome(null);
    setBlank(false);

    try {
      const result = await readTagPayload(NFC_PROMPT);

      if (result.kind === "read") {
        /*
          Straight to the same lookup the typed code uses. The payload is not
          parsed here: `/api/scan/resolve` decides what a token means, and a
          client that pre-judged it would either refuse a tag the server would
          have accepted or quietly rewrite one into something else.
        */
        await look(result.payload);
        return;
      }

      if (result.kind === "empty") {
        /*
          Blank, which is not a fault. Staff are offered the assignment flow
          below; anybody else gets the plain statement, because the search it
          opens returns owner names and this screen is open to everyone.
        */
        setBlank(true);
        if (!canAssign) {
          setNfcNote("This tag is blank. It has not been assigned to an animal yet.");
        }
      } else if (result.kind === "error") {
        setNfcNote(result.message);
      }
      // A cancellation says nothing. The person who pressed Cancel knows.
    } finally {
      setScanning(false);
    }
  }

  return (
    <View style={{ gap: 16 }}>
      {/*
        Where the phone can scan, this card LEADS, because tapping a collar is
        the primary action and typing 32 characters one-handed is the fallback.
        Where it cannot, the card is not rendered at all and the code entry
        stands on its own — the same call the web app makes, for the same
        reason: a permanent notice explaining a limitation, sitting above the
        control that actually works, makes the ordinary case look like a fault.
      */}
      {nfc === "ready" || nfc === "disabled" ? (
        <Card>
          <CardTitle>Tap the collar tag</CardTitle>

          {nfc === "disabled" ? (
            <>
              <Hint>
                NFC is switched off. Turn it on in your phone&apos;s settings, then come back to
                this screen.
              </Hint>
              {/*
                Deliberately no button. Android cannot be asked to enable NFC
                from inside an app, so a control here could only ever fail —
                and a button that never works is worse than no button.
              */}
            </>
          ) : (
            <>
              <Hint>
                Hold the top of the phone flat against the tag. It reads the tag&apos;s code only —
                no name, address or contact number is stored on a collar.
              </Hint>

              {scanning ? (
                <>
                  <Banner tone="info" title="Waiting for a tag">
                    <Text style={{ fontSize: 13, lineHeight: 19 }}>{NFC_PROMPT}</Text>
                  </Banner>
                  <Button label="Cancel" variant="secondary" onPress={() => void cancelRead()} />
                </>
              ) : (
                <Button label="Scan a tag" onPress={() => void scan()} disabled={busy} />
              )}
            </>
          )}

          {nfcNote ? (
            <Banner tone="warn" title="Nothing was read">
              <Text style={{ fontSize: 13, lineHeight: 19 }}>{nfcNote}</Text>
            </Banner>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <CardTitle>{nfc === "ready" ? "Or enter the code" : "Identify a pet"}</CardTitle>
        <Hint>
          Type the code printed on the collar tag.
          {nfc === "unsupported"
            ? " This phone cannot tap-to-scan — it needs NFC hardware and a build that includes it."
            : ""}
        </Hint>

        <Field
          label="Tag code"
          value={code}
          onChangeText={setCode}
          placeholder="32-character tag code"
          autoCapitalize="none"
        />

        <Button
          label="Look up"
          onPress={() => void lookUp()}
          busy={busy}
          disabled={!code.trim() || scanning}
        />

        <Outcome outcome={outcome} />
      </Card>

      {/*
        The assignment flow, only where it can be honoured. The server checks
        `manage_tags` on both endpoints it uses — this decides what to offer.
      */}
      {blank && canAssign ? (
        <TagAssign baseUrl={baseUrl} role={role} onDone={() => setBlank(false)} />
      ) : null}
    </View>
  );
}

function Outcome({ outcome }: { outcome: ScanRequestOutcome | null }) {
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
    case "known":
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

          {r.pet.owner ? (
            <View style={{ marginTop: 8 }}>
              <Text style={{ fontWeight: "600", color: theme.color.text }}>
                {r.pet.owner.fullName}
              </Text>
              <Text style={styles.bodyText}>
                {[r.pet.owner.contactNumber, r.pet.owner.barangayName].filter(Boolean).join(" · ")}
              </Text>
            </View>
          ) : (
            <Text style={{ fontSize: 12, color: theme.color.textSubtle, marginTop: 8 }}>
              Owner contact details are not included for your role.
            </Text>
          )}
        </Banner>
      );

    case "unknown":
      return (
        <Banner tone="warn" title="Tag not recognised">
          <Text style={styles.bodyText}>
            This tag is readable but is not registered in IdentiPet.
          </Text>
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
        <Banner tone="bad" title="Unreadable tag">
          <Text style={styles.bodyText}>{r.detail}</Text>
        </Banner>
      );

    case "unassigned":
      return (
        <Banner tone="warn" title={r.label ? `${r.label} · Not assigned` : "Not assigned"}>
          <Text style={styles.bodyText}>
            This tag is not linked to a pet yet. Staff link it from the pet&apos;s record in
            IdentiPet.
          </Text>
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
