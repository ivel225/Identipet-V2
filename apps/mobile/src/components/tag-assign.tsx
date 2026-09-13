import { useRef, useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import type { DeviceTagIssued, DeviceTaggablePet, UserRole } from "@identipet/domain";
import { assignControl, type Stage } from "../tag-assign-stage";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint } from "./ui";
import { issueTagForPet, searchPets } from "../api";
import { writeTagPayload } from "../nfc";
import { useSession } from "../use-session";
import { useTheme } from "../use-theme";

/**
 * Assign a blank tag to a pet, and write it, on the phone.
 *
 * The web app can do everything here except the last step. Web NFC exposes
 * `scan()` and `write()` and nothing else — no call to make a tag read-only,
 * and no raw access to the lock bytes — so locking can only happen through a
 * native library, which means here.
 *
 * ## Locking is offered, not assumed
 *
 * NTAG215's lock bits are one-way in silicon. A locked collar can never be
 * rewritten, so a tag recovered from a deregistered animal becomes scrap
 * rather than stock. For tags bought in bulk by a municipal office that may be
 * the wrong trade, and it is not a decision this screen should make on
 * somebody's behalf — so it is a choice, defaulted OFF, with the consequence
 * stated next to it.
 *
 * An unlocked tag is not unprotected: rewriting one does not forge a record,
 * because the register resolves a token to an animal and a rewritten tag
 * simply stops resolving. It reports as unknown, which is visible, rather than
 * as somebody else's pet, which would not be.
 */

const PROMPT = "Hold the blank tag against the top of your phone.";

export function TagAssign({
  baseUrl,
  role,
  onDone,
}: {
  baseUrl: string;
  role: UserRole;
  onDone: () => void;
}) {
  const theme = useTheme();
  const { token } = useSession();

  const [stage, setStage] = useState<Stage>({ kind: "searching" });
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [lock, setLock] = useState(false);

  /*
    A ref, not the `busy` state, because state is the thing that has not
    updated yet.

    `disabled` on a Pressable only takes effect on the next render, so two taps
    inside one frame both fire and both mint a payload. That window is small
    and the loss inside it is permanent, which is the combination a ref is for.
    `search` is left on the state guard deliberately: a duplicate search costs
    a round trip and nothing else.
  */
  const issuing = useRef(false);

  async function identity() {
    return { baseUrl, role, accessToken: await token(baseUrl) };
  }

  async function search() {
    if (query.trim().length < 2 || busy) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await searchPets(query.trim(), await identity());
      if (result.kind === "results") setMatches(result.pets);
      else setNote(result.message);
    } finally {
      setBusy(false);
    }
  }

  async function assign(pet: DeviceTaggablePet) {
    if (issuing.current) return;
    issuing.current = true;

    setBusy(true);
    setNote(null);
    setStage({ kind: "issuing", petId: pet.id });
    try {
      const result = await issueTagForPet(pet.id, await identity());
      if (result.kind === "issued") {
        setStage({ kind: "ready", issued: result.issued });
      } else {
        // Back to the results, so the buttons come back and another pet can
        // be tried. Staying in `issuing` would leave every row refused with
        // nothing in flight.
        setStage({ kind: "searching" });
        setNote(result.message);
      }
    } finally {
      issuing.current = false;
      setBusy(false);
    }
  }

  async function write(issued: DeviceTagIssued) {
    setStage({ kind: "writing", issued });
    setNote(null);

    const result = await writeTagPayload(issued.payload, PROMPT, { lock });

    if (result.kind === "written") {
      setStage({ kind: "written", issued, locked: result.locked, lockFailed: result.lockFailed });
      return;
    }

    /*
      Back to `ready`, never back to the search.

      The payload has been issued and exists nowhere else — losing this screen
      would leave a live tag record against an animal with nothing written to
      any collar, recoverable only by deactivating it and starting again. A
      failed write must keep the code on screen so it can be retried.
    */
    setStage({ kind: "ready", issued });

    if (result.kind === "occupied") {
      setNote("That tag already carries data, so it was left alone. Use a blank tag.");
    } else if (result.kind === "error") {
      setNote(result.message);
    }
    // A cancellation says nothing: the person who cancelled knows.
  }

  if (stage.kind === "written") {
    return (
      <Card>
        <CardTitle>Written to the tag</CardTitle>
        <Banner
          tone={stage.lockFailed ? "warn" : "ok"}
          title={
            stage.lockFailed
              ? "Written, but not locked"
              : stage.locked
                ? "Written and locked"
                : "Written"
          }
        >
          <Text style={{ fontSize: 13, lineHeight: 19 }}>
            {stage.issued.petName}&apos;s collar now carries its code.
            {stage.locked ? " It is permanently read-only and cannot be rewritten." : ""}
            {/*
              Said plainly, because the tag IS usable and the old behaviour was
              to report this as a write failure — after which a retry called
              the tag another animal's and a good collar went in the bin.
            */}
            {stage.lockFailed
              ? " The code is on the tag and was read back, but the lock did not take. The tag works; it can still be rewritten. Lock it later or use it as it is."
              : ""}
          </Text>
        </Banner>
        <Hint>
          Scan it on this screen to verify it. Until that succeeds the tag stays issued, not active
          — an unverified tag may never have reached hardware.
        </Hint>
        <Button label="Done" onPress={onDone} />
      </Card>
    );
  }

  if (stage.kind === "ready" || stage.kind === "writing") {
    const writing = stage.kind === "writing";

    return (
      <Card>
        <CardTitle>Write the tag for {stage.issued.petName}</CardTitle>
        <Hint>
          This code is shown once and is stored only as a hash, so it cannot be recovered. If it is
          lost before it reaches a tag, deactivate the tag and issue another.
        </Hint>

        <Text
          accessibilityLabel="Tag payload to write"
          selectable
          style={{
            marginTop: theme.space(2),
            padding: theme.space(3),
            borderRadius: 10,
            backgroundColor: theme.color.surfaceSunken,
            color: theme.color.text,
            fontFamily: "monospace",
            fontSize: 12,
          }}
        >
          {stage.issued.payload}
        </Text>

        <View style={{ marginTop: theme.space(3), gap: theme.space(2) }}>
          <Chip
            label={lock ? "Will lock permanently" : "Leave rewritable"}
            active={lock}
            onPress={() => setLock((on) => !on)}
          />
          <Hint>
            {lock
              ? "Locking cannot be undone. This collar can never be reused for another animal."
              : "The tag can be rewritten later. A rewritten tag stops resolving and reports as unknown, rather than resolving to the wrong animal."}
          </Hint>
        </View>

        {writing ? (
          <Banner tone="info" title="Waiting for the tag">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{PROMPT}</Text>
          </Banner>
        ) : (
          <Button label="Write to tag" onPress={() => void write(stage.issued)} />
        )}

        {note ? (
          <Banner tone="warn" title="Not written">
            <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
          </Banner>
        ) : null}
      </Card>
    );
  }

  return (
    <Card>
      <CardTitle>Assign this tag to a pet</CardTitle>
      <Hint>
        It belongs to nothing yet. Find the animal it is for, and a code will be issued to write
        onto it.
      </Hint>

      <Field
        label="Search pets"
        value={query}
        onChangeText={setQuery}
        placeholder="Pet name, breed or markings"
        autoCapitalize="none"
      />

      <Button
        label="Search"
        onPress={() => void search()}
        busy={busy && stage.kind === "searching"}
        /*
          Refused while a code is being issued, because `search` refuses itself
          in that state anyway — and a control that looks pressable and does
          nothing reads as the app having frozen.
        */
        disabled={query.trim().length < 2 || stage.kind === "issuing"}
      />

      {note ? (
        <Banner tone="warn" title="Could not search">
          <Text style={{ fontSize: 13, lineHeight: 19 }}>{note}</Text>
        </Banner>
      ) : null}

      {matches?.length === 0 ? (
        <Hint>No pets match that. Register the animal first, then come back to its tag.</Hint>
      ) : null}

      {matches?.map((pet) => (
        <View
          key={pet.id}
          style={{
            marginTop: theme.space(3),
            paddingTop: theme.space(3),
            borderTopWidth: 1,
            borderTopColor: theme.color.border,
            gap: theme.space(2),
          }}
        >
          <Text style={{ color: theme.color.text, fontSize: 15, fontWeight: "600" }}>
            {pet.name}
          </Text>
          <Text style={{ color: theme.color.textMuted, fontSize: 13 }}>
            {pet.species} · {pet.ownerName}
          </Text>

          {/*
            A pet may hold only one live tag, enforced by a partial unique
            index. Said here rather than discovered when the button fails, so
            the answer arrives before a tag is against the phone.
          */}
          {pet.hasLiveTag ? (
            <Hint>Already has a live tag. Replace it from the web app first.</Hint>
          ) : (
            <Button
              label={`Assign to ${pet.name}`}
              variant="secondary"
              onPress={() => void assign(pet)}
              {...assignControl(stage.kind === "issuing" ? stage.petId : null, pet.id)}
            />
          )}
        </View>
      ))}
    </Card>
  );
}
