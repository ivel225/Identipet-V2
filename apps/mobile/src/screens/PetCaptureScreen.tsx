import { useState } from "react";
import { View } from "react-native";
import { Text } from "../components/text";
import {
  fieldErrorsFrom,
  petInputSchema,
  type PetSexChoice,
  type UserRole,
} from "@identipet/domain";
import { PET_SEX_OPTIONS } from "../pet-sex";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint, useStyles } from "../components/ui";
import { CaptureNotSaved, enqueue } from "../outbox";
import { petOwnerFields, type OwnerRef } from "../owner-ref";
import { capturePhoto, enqueuePhoto, type CaptureResult } from "../photos";
import { useScrollTop } from "../scroll-top";
import { enqueueTagLink } from "../tag-links";
import { savedAgo, stockWithSavedCopy } from "../stock-cache";
import { Select } from "../components/select";
import { DEFAULT_TAG_WRITE_SETTINGS, TagAssign, TagWriteOptions } from "../components/tag-assign";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { sessionCan } from "../auth";
import { UNSAVED_INPUT, useUnsavedChanges } from "../unsaved";
import { LocationCaptureScreen } from "./LocationCaptureScreen";

/**
 * The form's own shape.
 *
 * Written out rather than inferred with `as const`, which narrows `species` to
 * the literal "dog" and makes every other option unassignable. Text inputs hold
 * strings; the schema turns blanks into nulls at the boundary.
 */
interface PetFields {
  name: string;
  species: "dog" | "cat" | "other";
  breed: string;
  /** Nothing is chosen in advance: saving needs Male or Female. */
  sex: PetSexChoice | "";
  color: string;
  birthDate: string;
  distinguishingMarks: string;
}

const EMPTY: PetFields = {
  name: "",
  species: "dog",
  breed: "",
  sex: "",
  color: "",
  birthDate: "",
  distinguishingMarks: "",
};

const SPECIES = [
  { value: "dog", label: "Dog" },
  { value: "cat", label: "Cat" },
  { value: "other", label: "Other" },
] as const;

/**
 * Record an animal against a household captured moments ago, with no signal.
 *
 * The household has no server id yet — it gets one when the sync response
 * arrives, which may be hours later. So the animal references the OPERATION
 * that creates the household (`ownerClientOperationId`) rather than an id that
 * does not exist. The server resolves that reference against the same ledger
 * that makes replays idempotent, so this works whether the household is sent
 * in the same batch or days earlier.
 *
 * Before this existed, field staff could register a household offline and none
 * of its animals — which is the whole situation offline mode is for.
 *
 * The animal is validated against the SAME schema the web form and the server
 * use, minus `ownerId`: there is no owner id to validate yet, and inventing a
 * placeholder to satisfy the schema would put a fabricated uuid on the wire.
 */
const petFieldsSchema = petInputSchema.omit({ ownerId: true });

export function PetCaptureScreen({
  baseUrl,
  role,
  owner,
  householdName,
  askLocation = false,
  onDone,
}: {
  baseUrl: string;
  role: UserRole;
  /**
   * The household this animal belongs to — either one captured moments ago
   * and not yet sent, or one already in the register. See `OwnerRef`.
   */
  owner: OwnerRef;
  householdName: string;
  /**
   * Whether finishing goes through "where is this household?" first.
   *
   * Only for a household captured moments ago WITHOUT a point. It used to be
   * asked every time, so registering a pet to a household already in the
   * register — which has its own Record location button — asked for its
   * location again, and the location step was the only way off this screen.
   */
  askLocation?: boolean;
  /** Finished. Names the animals saved, for the screen this returns to. */
  onDone: (saved: string[]) => void;
}) {
  const styles = useStyles();
  const scrollTop = useScrollTop();

  /*
    A collar tag from storage, as the console's Register a pet form offers it:
    to staff with manage_tags, from tags already written and confirmed. The
    animal is queued, so the link is queued behind it (see tag-links.ts).
  */
  const { session } = useSession();
  const canTag = sessionCan(session, "manage_tags") && sessionCan(session, "register_records");
  const identity = useIdentity(baseUrl, role);
  const stock = useBrowse(
    async () =>
      // With no signal, the copy of Tag storage last saved on this phone.
      canTag
        ? stockWithSavedCopy(await identity(), session?.profileId)
        : { kind: "ok" as const, data: { rows: [], savedAt: null } },
    [identity, canTag],
  );
  /*
    Chosen by the row's id, not its printed ID: a tag numbered here offline may
    share its proposed ID with a real one another phone registered meanwhile,
    and choosing by ID would link that other phone's tag.
  */
  const [tagChoice, setTagChoice] = useState("");
  const [usedTags, setUsedTags] = useState<string[]>([]);
  // Nothing offered on a failed load: the browse hook keeps the previous list,
  // which may be the one that just expired.
  const tagOptions = (stock.problem ? [] : (stock.data?.rows ?? [])).filter(
    (tag) => tag.status === "active" && !usedTags.includes(tag.id),
  );
  const chosenTag = tagOptions.find((tag) => tag.id === tagChoice);
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState(false);
  /** A local save that failed: the form is kept exactly as typed. */
  const [saveProblem, setSaveProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<string[]>([]);
  const [tagSettings, setTagSettings] = useState(DEFAULT_TAG_WRITE_SETTINGS);
  const [tagTarget, setTagTarget] = useState<{ petClientOperationId: string; name: string } | null>(
    null,
  );

  /*
    A visit runs household, then its animals, then where it is. Location comes
    last on purpose: it is the only optional step, and asking for it before the
    records exist would put a permission prompt in front of the work.
  */
  const [atLocation, setAtLocation] = useState(false);

  /*
    A photograph for the animal currently being entered.

    Held here until the animal is saved, because it is queued against that
    animal's operation id — which does not exist until enqueue() mints it.
  */
  const [photo, setPhoto] = useState<CaptureResult | null>(null);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);

  // An animal half-entered, or a photograph taken for it, not yet saved.
  const typed =
    photo !== null ||
    tagChoice !== "" ||
    (Object.keys(EMPTY) as (keyof PetFields)[]).some((key) => form[key] !== EMPTY[key]);
  useUnsavedChanges(!atLocation && typed ? UNSAVED_INPUT : null);

  function set<K extends keyof PetFields>(key: K) {
    return (value: PetFields[K]) => setForm((f) => ({ ...f, [key]: value }));
  }

  async function takePhoto(source: "camera" | "library") {
    setPhotoProblem(null);
    let result: Awaited<ReturnType<typeof capturePhoto>>;
    try {
      result = await capturePhoto(source);
    } catch {
      // Said, not swallowed: see RecordScreens' addPhoto.
      setPhotoProblem("The photograph could not be saved on this phone. Try again.");
      return;
    }

    if (result.ok) {
      setPhoto(result);
      return;
    }
    // Cancelling is not a problem worth reporting; declining a permission or
    // handing over an unreadable file is.
    if (!("cancelled" in result)) setPhotoProblem(result.reason);
  }

  /*
    Leaving, with or without animals.

    "Save animal" used to clear the form and stay, which suits a household with
    four dogs and nobody else: everybody registering one animal saw the same
    form come back and reasonably concluded the save had not worked. Saving now
    FINISHES, as the console's Save does, and staying for another animal is the
    explicit choice — "Save and add another".
  */
  function finish(names: string[]) {
    if (askLocation) {
      setAtLocation(true);
      scrollTop();
      return;
    }
    onDone(names);
  }

  async function save(then: "finish" | "another" | "tag") {
    if (busy || (then === "tag" && !canTag)) return;
    const parsed = petFieldsSchema.safeParse(form);

    if (!parsed.success) {
      setErrors(fieldErrorsFrom(parsed.error));
      // The first complaint may be above the fold; the Save button is not.
      scrollTop();
      return;
    }

    setErrors({});
    setBusy(true);
    try {
      /*
        The owner reference is spread rather than named, because where it goes
        depends on which kind it is: an id belongs inside the payload and an
        operation reference beside it. `syncOperationSchema` refuses an
        operation carrying both, or neither.
      */
      const { ownerId, ownerClientOperationId } = petOwnerFields(owner);

      setSaveProblem(null);
      let petRef: string;
      try {
        petRef = await enqueue({
          entity: "pet_draft",
          ...(ownerClientOperationId ? { ownerClientOperationId } : {}),
          payload: ownerId ? { ...parsed.data, ownerId } : parsed.data,
        });
      } catch (error) {
        setSaveProblem(
          error instanceof CaptureNotSaved
            ? error.message
            : "This phone could not save the animal. Try again.",
        );
        scrollTop();
        return;
      }

      // The picture is keyed to the operation that creates the animal. It
      // uploads once that animal has a server id, which is the same
      // wait-for-the-record shape the animal itself uses for its household.
      if (chosenTag && then !== "tag") {
        // A tag numbered here offline is linked by its operation, not its ID:
        // its ID is only settled once it registers.
        await enqueueTagLink({
          petClientOperationId: petRef,
          label: chosenTag.label,
          offlineTagId: chosenTag.offlineTagId,
        });
        setUsedTags((used) => [...used, chosenTag.id]);
        setTagChoice("");
      }

      if (photo) {
        await enqueuePhoto({
          petClientOperationId: petRef,
          fileUri: photo.fileUri,
          byteLength: photo.byteLength,
        });
      }

      const names = [...saved, parsed.data.name];
      setSaved(names);
      setForm(EMPTY);
      setPhoto(null);
      setPhotoProblem(null);

      if (then === "tag") {
        setTagChoice("");
        setTagTarget({ petClientOperationId: petRef, name: parsed.data.name });
        scrollTop();
      } else if (then === "finish") {
        finish(names);
      } else {
        // Back to the top, where the banner says it worked and the Name
        // field is waiting for the next animal.
        scrollTop();
      }
    } finally {
      setBusy(false);
    }
  }

  if (tagTarget) {
    return (
      <TagAssign
        key={tagTarget.petClientOperationId}
        baseUrl={baseUrl}
        role={role}
        target={tagTarget}
        initialSettings={tagSettings}
        autoStart
        writeLabel="Write new NFC tag"
        onOfflineConfirmed={stock.reload}
        onDone={() => {
          setTagTarget(null);
          setTagSettings(DEFAULT_TAG_WRITE_SETTINGS);
          scrollTop();
        }}
      />
    );
  }

  if (atLocation) {
    return (
      <LocationCaptureScreen
        owner={owner}
        householdName={householdName}
        onDone={() => onDone(saved)}
      />
    );
  }

  return (
    <View style={{ gap: 16 }}>
      <Card>
        <CardTitle>Animals in this household</CardTitle>
        <Hint>
          {owner.kind === "registered"
            ? `Registering an animal to ${householdName}. It is saved on this phone and sent to the office with everything else in the queue.`
            : `${householdName} was saved to this device. Add its animals now — they are linked to that household even though neither has reached the office yet.`}
        </Hint>

        {saveProblem ? (
          <Banner tone="bad" title="Not saved">
            <Text style={styles.bodyText}>{saveProblem}</Text>
          </Banner>
        ) : null}

        {saved.length > 0 ? (
          <Banner
            tone="ok"
            title={`${saved.length} animal${saved.length === 1 ? "" : "s"} saved on this phone`}
          >
            <Text style={styles.bodyText}>{saved.join(", ")}</Text>
          </Banner>
        ) : null}

        <Field
          label="Name"
          value={form.name}
          onChangeText={set("name")}
          autoCapitalize="words"
          error={errors.name?.join(" ")}
        />

        <Text style={styles.label}>Species</Text>
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
          accessibilityRole="radiogroup"
        >
          {SPECIES.map((option) => (
            <Chip
              key={option.value}
              label={option.label}
              active={form.species === option.value}
              onPress={() => set("species")(option.value)}
            />
          ))}
        </View>

        <Text style={styles.label}>Sex</Text>
        <View
          style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}
          accessibilityRole="radiogroup"
        >
          {PET_SEX_OPTIONS.map((option) => (
            <Chip
              key={option.id}
              label={option.label}
              active={form.sex === option.id}
              onPress={() => set("sex")(option.id)}
            />
          ))}
        </View>
        {errors.sex?.length ? <Text style={styles.error}>{errors.sex.join(" ")}</Text> : null}

        <Field
          label="Breed"
          value={form.breed}
          onChangeText={set("breed")}
          autoCapitalize="words"
          error={errors.breed?.join(" ")}
        />
        <Field
          label="Colour"
          value={form.color}
          onChangeText={set("color")}
          error={errors.color?.join(" ")}
        />
        <Field
          label="Birth date"
          value={form.birthDate}
          onChangeText={set("birthDate")}
          hint="YYYY-MM-DD. Leave blank if the household does not know."
          autoCapitalize="none"
          error={errors.birthDate?.join(" ")}
        />
        <Field
          label="Distinguishing marks"
          value={form.distinguishingMarks}
          onChangeText={set("distinguishingMarks")}
          hint="What would identify this animal if its collar were lost."
          error={errors.distinguishingMarks?.join(" ")}
        />

        {canTag ? (
          <View style={{ marginTop: 12, gap: 6 }}>
            <Text style={styles.label}>Collar tag (optional)</Text>
            <Select
              label="Collar tag"
              value={tagChoice}
              options={[
                {
                  id: "",
                  label: tagOptions.length > 0 ? "No tag yet" : "No confirmed tags in storage",
                },
                ...tagOptions.map((tag) => ({
                  id: tag.id,
                  label: tag.offlineTagId ? `${tag.label} · numbered on this phone` : tag.label,
                })),
              ]}
              onChange={setTagChoice}
            />
            <Button
              label="Write new NFC tag"
              icon="nfc"
              onPress={() => void save("tag")}
              busy={busy}
            />
            <TagWriteOptions settings={tagSettings} onChange={setTagSettings} disabled={busy} />
            <Hint>Writing a new tag saves this animal first, then queues the link.</Hint>
            <Hint>
              {stock.problem?.kind === "offline"
                ? "No connection, and no recent copy of Tag storage is saved on this phone. Link a tag from the animal's record later."
                : stock.problem
                  ? stock.problem.message
                  : stock.data?.savedAt
                    ? `No connection: Tag storage as saved on this phone ${savedAgo(stock.data.savedAt)} ago. Linked once the animal reaches the office; if another phone links the same tag first, the Queue will say so.`
                    : "Linked once the animal reaches the office."}
            </Hint>
          </View>
        ) : null}

        {photo ? (
          <Banner tone="ok" title="Photograph ready">
            <Text style={styles.bodyText}>
              {photo.strippedSegments > 0
                ? `${photo.strippedSegments} metadata section${photo.strippedSegments === 1 ? "" : "s"} removed on this phone, including any location the camera recorded.`
                : "The picture carried no embedded metadata."}
            </Text>
          </Banner>
        ) : null}

        {photoProblem ? (
          <Banner tone="warn" title="No photograph attached">
            <Text style={styles.bodyText}>{photoProblem}</Text>
          </Banner>
        ) : null}

        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            label={photo ? "Retake photograph" : "Take a photograph"}
            onPress={() => void takePhoto("camera")}
            variant="secondary"
          />
          <Button
            label="Choose from gallery"
            onPress={() => void takePhoto("library")}
            variant="secondary"
          />
        </View>

        <Button label="Save" onPress={() => void save("finish")} busy={busy} />
        <Button
          label="Save and add another"
          onPress={() => void save("another")}
          variant="secondary"
          disabled={busy}
        />
        {/*
          A household captured just now is already saved, animals or not, so
          leaving without one is a real choice and is offered by name. One that
          was already in the register has the back link for that.
        */}
        {saved.length > 0 || owner.kind === "draft" ? (
          <Button
            label={saved.length > 0 ? "Done" : "No animals to add"}
            onPress={() => finish(saved)}
            variant="secondary"
            disabled={busy}
          />
        ) : null}
      </Card>
    </View>
  );
}
