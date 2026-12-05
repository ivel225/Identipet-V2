import { useEffect, useRef, useState, type ReactNode } from "react";
import { Clipboard, View } from "react-native";
import {
  parseTagLabel,
  SUGGESTION_DELAY_MS,
  SUGGESTION_LIMIT,
  type DeviceTaggablePet,
  type UserRole,
} from "@identipet/domain";
import { Text } from "./text";
import { Banner, Button, Card, CardTitle, Chip, Field, Hint } from "./ui";
import {
  actOnTag,
  confirmWrittenTag,
  issueStockTag,
  renameTagId,
  resolveTag,
  searchPets,
  type RequestIdentity,
} from "../api";
import {
  discardOfflineTag,
  holdOfflineTagWrite,
  knownTagLabels,
  markOfflineTagConfirmed,
  markOfflineTagNotWritten,
  markOfflineTagWriting,
  markOfflineTagWritten,
  nextProposedLabel,
  prepareOfflineTag,
  registerTagLabels,
} from "../offline-tags";
import { discardTagLinkForOfflineTag, enqueueTagLink } from "../tag-links";

/** `TagLinkWaitingError`'s name: matched by name so a mocked queue module still works. */
const TAG_LINK_WAITING = "TagLinkWaitingError";
import { rememberSeenStockLabels, savedStock, seenStockLabels } from "../stock-cache";
import { identifyOffline } from "../offline-register";
import { tokenDigest } from "../scan-digest";
import {
  idNeedsSave,
  idRefusedNote,
  occupiedTagReason,
  offlineLinkFor,
  reserveRoute,
  STOCK_ROW,
  type IssuedTag,
  type Stage,
} from "../tag-assign-stage";
import { checkNfc, writeTagPayload } from "../nfc";
import { useOfflinePetSuggestions, type OfflinePetChoice } from "../picker-suggestions";
import { viewerCan } from "../auth";
import { currentGeneration, isCurrentGeneration } from "../scope";
import { useSession } from "../use-session";
import { useUnsavedChanges } from "../unsaved";

export type TagWriteTarget =
  | { id: string; name: string; petClientOperationId?: never }
  | { petClientOperationId: string; name: string; id?: never };

export interface TagWriteSettings {
  label: string;
  lock: boolean;
}

export const DEFAULT_TAG_WRITE_SETTINGS: TagWriteSettings = { label: "", lock: false };

export function TagWriteOptions({
  settings,
  onChange,
  disabled,
  children,
}: {
  settings: TagWriteSettings;
  onChange: (settings: TagWriteSettings) => void;
  disabled?: boolean;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        label={open ? "Hide options" : "More options"}
        variant="secondary"
        onPress={() => setOpen(!open)}
        disabled={disabled}
      />
      {open ? (
        <View style={{ gap: 8 }}>
          <Field
            label="Custom pre-printed Tag ID"
            value={settings.label}
            onChangeText={(label) => onChange({ ...settings, label })}
            autoCapitalize="none"
            placeholder="e.g. CDO-000024"
          />
          <Chip
            label="Lock chip permanently"
            active={settings.lock}
            onPress={() => onChange({ ...settings, lock: !settings.lock })}
          />
          {settings.lock ? <Hint>Locking cannot be undone.</Hint> : null}
          {children}
        </View>
      ) : null}
    </>
  );
}
export interface TagReplacement {
  oldTagId: string;
  reason: string;
  settings?: TagWriteSettings;
}

const PROMPT = "Hold the blank tag flat against the back of your phone.";
type Note = { title: string; tone: "warn" | "bad" | "info"; text: string };

function TagPetPicker({
  baseUrl,
  identity,
  onChoose,
}: {
  baseUrl: string;
  identity: () => Promise<RequestIdentity>;
  onChoose: (pet: OfflinePetChoice) => void;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const requestSeq = useRef(0);
  const identityRef = useRef(identity);
  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  const offlinePets = useOfflinePetSuggestions(offline, query, baseUrl);

  useEffect(() => {
    const trimmed = query.trim();
    const seq = ++requestSeq.current;
    let cancelled = false;

    async function run() {
      setSearching(true);
      setSearchNote(null);
      try {
        const result = await searchPets(trimmed || undefined, await identityRef.current());
        if (cancelled || seq !== requestSeq.current) return;
        if (result.kind === "results") {
          setOffline(false);
          setMatches(result.pets.slice(0, SUGGESTION_LIMIT));
        } else if (result.kind === "offline") {
          setOffline(true);
          setMatches(null);
        } else {
          setOffline(false);
          setMatches(null);
          setSearchNote(result.message);
        }
      } catch {
        if (cancelled || seq !== requestSeq.current) return;
        setOffline(true);
        setMatches(null);
      } finally {
        if (!cancelled && seq === requestSeq.current) setSearching(false);
      }
    }

    if (!trimmed) {
      void run();
      return () => {
        cancelled = true;
        requestSeq.current += 1;
      };
    }

    setSearching(false);
    const timer = setTimeout(() => {
      void run();
    }, SUGGESTION_DELAY_MS);
    return () => {
      cancelled = true;
      requestSeq.current += 1;
      clearTimeout(timer);
    };
  }, [query]);

  const trimmed = query.trim();

  return (
    <>
      <Field
        label="Assign to a pet"
        value={query}
        onChangeText={setQuery}
        placeholder="Pet name, breed or markings"
        autoCapitalize="none"
      />
      {offline ? (
        offlinePets.accessBlocked ? (
          <Hint>
            Could not reach the server. Saved copies are hidden until this account checks in online.
          </Hint>
        ) : offlinePets.loading && offlinePets.poolCount === 0 ? (
          <Hint>Loading saved pets…</Hint>
        ) : offlinePets.poolCount === 0 ? (
          <Hint>Could not reach the server. No saved pets on this phone yet.</Hint>
        ) : (
          <>
            <Hint>Could not reach the server. Showing saved records on this phone.</Hint>
            {offlinePets.pets.length === 0 ? <Hint>No saved pets match that search.</Hint> : null}
            {offlinePets.pets.map((pet) =>
              pet.hasLiveTag ? (
                <Hint key={pet.id}>{pet.name} already has a live tag.</Hint>
              ) : (
                <Button
                  key={pet.id}
                  label={`Use for ${pet.name}`}
                  variant="secondary"
                  onPress={() => onChoose(pet)}
                />
              ),
            )}
          </>
        )
      ) : (
        <>
          {searching && matches === null ? <Hint>Loading pets…</Hint> : null}
          {searchNote ? <Hint>{searchNote}</Hint> : null}
          {!searching && matches?.length === 0 ? (
            <Hint>{trimmed ? "No pets match that search." : "No registered pets yet."}</Hint>
          ) : null}
          {matches?.map((pet) =>
            pet.hasLiveTag ? (
              <Hint key={pet.id}>{pet.name} already has a live tag.</Hint>
            ) : (
              <Button
                key={pet.id}
                label={`Use for ${pet.name}`}
                variant="secondary"
                onPress={() => onChoose(pet)}
              />
            ),
          )}
        </>
      )}
    </>
  );
}

export function TagAssign({
  baseUrl,
  role,
  writeLabel = "Write new tag",
  target,
  replacement,
  autoStart = false,
  initialSettings = DEFAULT_TAG_WRITE_SETTINGS,
  disabled = false,
  onBusyChange,
  onOfflineConfirmed,
  onConfirmed,
  onDone,
}: {
  baseUrl: string;
  role: UserRole;
  writeLabel?: string;
  target?: TagWriteTarget;
  replacement?: TagReplacement;
  /** Only set when this card is mounted as a direct result of a write press. */
  autoStart?: boolean;
  initialSettings?: TagWriteSettings;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onOfflineConfirmed?: () => void;
  onConfirmed?: () => void;
  onDone?: () => void;
}) {
  const { token, session, scope } = useSession();
  const canWrite =
    viewerCan(session, role, "manage_tags") && viewerCan(session, role, "register_records");
  const [stage, setStage] = useState<Stage>({ kind: "searching" });
  const [chosenPet, setChosenPet] = useState<TagWriteTarget | null>(target ?? null);
  const [note, setNote] = useState<Note | null>(null);
  const [statusLine, setStatusLine] = useState(PROMPT);
  const [lock, setLock] = useState(initialSettings.lock);
  const [idDraft, setIdDraft] = useState(initialSettings.label);
  const [retry, setRetry] = useState(false);
  const [releaseWarning, setReleaseWarning] = useState(false);

  const operation = useRef<AbortController | null>(null);
  const unwrittenRef = useRef<IssuedTag | null>(null);
  const mayBeOnChip = useRef(new Set<string>());
  const recoveryChipId = useRef(new Map<string, string>());
  const chipWriteInFlight = useRef(false);
  const writeGeneration = useRef<number | null>(null);
  const needsRecovery = useRef(false);
  const closeAfterCancel = useRef(false);
  const releaseOfflineWrite = useRef<(() => void) | null>(null);

  function releaseWriteHold() {
    const release = releaseOfflineWrite.current;
    releaseOfflineWrite.current = null;
    release?.();
  }

  const busy = stage.kind === "issuing" || stage.kind === "writing" || stage.kind === "confirming";
  const issued = stage.kind === "ready" ? stage.issued : null;
  useUnsavedChanges(
    canWrite && busy ? "A tag write is in progress. Cancel it here before leaving." : null,
  );

  async function identity() {
    return { baseUrl, role, accessToken: await token(baseUrl) };
  }

  async function releaseUnwritten(tag: IssuedTag | null) {
    if (!tag || mayBeOnChip.current.has(tag.tagId) || chipWriteInFlight.current) return;
    const reason = { reason: "Released unused tag reservation before writing" };
    try {
      if (tag.offlineId) {
        if (!(await discardOfflineTag(tag.offlineId))) throw new Error("Could not discard tag.");
        await discardTagLinkForOfflineTag(tag.offlineId);
        return;
      }
      if (writeGeneration.current !== null && !isCurrentGeneration(writeGeneration.current))
        throw new Error("The account changed.");
      const who = await identity();
      if (writeGeneration.current !== null && !isCurrentGeneration(writeGeneration.current))
        throw new Error("The account changed.");
      const released = await actOnTag(tag.tagId, "release_unwritten", reason, who);
      if (released.kind === "refused" && released.status === 400) {
        const removed = await actOnTag(tag.tagId, "remove", reason, who);
        if (removed.kind !== "done") throw new Error(removed.message);
      } else if (released.kind !== "done") {
        throw new Error(released.message);
      }
    } catch {
      setReleaseWarning(true);
    }
  }

  async function clearUnused(tag: IssuedTag) {
    if (mayBeOnChip.current.has(tag.tagId)) return;
    unwrittenRef.current = null;
    if (tag.offlineId) {
      await markOfflineTagNotWritten(tag.offlineId);
      releaseWriteHold();
    }
    await releaseUnwritten(tag);
    setStage({ kind: "searching" });
  }

  /** Reserve a Tag ID only after the write action. */
  async function reserveTag(signal: AbortSignal): Promise<IssuedTag | null> {
    setStage({ kind: "issuing", petId: STOCK_ROW });
    const availability = await checkNfc();
    if (signal.aborted || availability !== "ready") {
      setStage({ kind: "searching" });
      if (!signal.aborted) {
        setNote({
          title: "NFC unavailable",
          tone: "warn",
          text:
            availability === "disabled"
              ? "Turn on NFC in the phone's settings and try again."
              : "Writing a tag needs a phone and build with NFC support.",
        });
      }
      return null;
    }
    // A waiting capture needs a durable link to its operation, even when the
    // phone currently has signal. Use the local tag queue for that pair.
    if (chosenPet?.petClientOperationId) return numberOffline();
    let result: Awaited<ReturnType<typeof issueStockTag>> | null = null;
    try {
      result = await issueStockTag(await identity());
    } catch {
      // An unreachable register can be handled by local numbering.
    }

    const route = reserveRoute(
      result === null
        ? { kind: "threw" }
        : result.kind === "refused"
          ? { kind: "refused", status: result.status }
          : { kind: result.kind },
      replacement !== undefined,
    );
    if (route === "use_issued" && result?.kind === "issued") {
      if (result.issued.label) void rememberSeenStockLabels(baseUrl, [result.issued.label]);
      const reserved: IssuedTag = {
        ...result.issued,
        petId: chosenPet?.id ?? null,
        petName: chosenPet?.name ?? null,
      };
      unwrittenRef.current = reserved;
      return reserved;
    }
    if (route === "number_offline") return numberOffline();

    setStage({ kind: "searching" });
    setNote({
      title: route === "needs_connection" ? "No connection" : "Could not prepare a Tag ID",
      tone: "warn",
      text:
        route === "needs_connection"
          ? "Replacement and rewriting need a connection to check the register."
          : result && "message" in result
            ? result.message
            : "The register refused a new Tag ID.",
    });
    return null;
  }

  async function numberOffline(): Promise<IssuedTag | null> {
    if (!session) {
      setStage({ kind: "searching" });
      setNote({ title: "Signed out", tone: "warn", text: "Sign in again to write tags." });
      return null;
    }
    const known = await knownTagLabels({
      stock: (await savedStock(baseUrl))?.rows ?? null,
      seen: await seenStockLabels(baseUrl),
      register: await registerTagLabels(scope),
      baseUrl,
    });
    const parsed = parseTagLabel(idDraft.trim());
    const customLabel = parsed.ok ? parsed.label : null;
    if (customLabel && known.some((label) => label.toUpperCase() === customLabel.toUpperCase())) {
      setStage({ kind: "searching" });
      setNote({
        title: "Tag ID already used",
        tone: "warn",
        text: "Choose a different printed ID, or leave it blank to number automatically.",
      });
      return null;
    }
    const proposed = customLabel ?? nextProposedLabel(known);
    const { id, payload } = await prepareOfflineTag(proposed, {
      profileId: session.profileId,
      baseUrl,
      displayName: session.displayName,
    });
    const reserved: IssuedTag = {
      tagId: `offline:${id}`,
      label: proposed,
      payload,
      petId: chosenPet?.id ?? null,
      petClientOperationId: chosenPet?.petClientOperationId,
      petName: chosenPet?.name ?? null,
      offlineId: id,
    };
    unwrittenRef.current = reserved;
    return reserved;
  }

  function choosePet(pet: OfflinePetChoice | null) {
    setChosenPet(
      pet
        ? pet.petClientOperationId
          ? { petClientOperationId: pet.petClientOperationId, name: pet.name }
          : { id: pet.id, name: pet.name }
        : null,
    );
  }

  async function writeAndConfirm(existingIssued?: IssuedTag) {
    if (operation.current || disabled || !canWrite) return;
    const controller = new AbortController();
    const generation = existingIssued
      ? (writeGeneration.current ?? currentGeneration())
      : currentGeneration();
    if (!isCurrentGeneration(generation)) return;
    writeGeneration.current = generation;
    operation.current = controller;

    onBusyChange?.(true);
    setNote(null);
    try {
      if (idDraft.trim() !== "") {
        const parsed = parseTagLabel(idDraft);
        if (!parsed.ok || parsed.label === null) {
          setNote({
            title: "Tag ID not saved",
            tone: "warn",
            text: parsed.ok ? "The tag needs an ID." : parsed.message,
          });
          return;
        }
      }

      const issued = existingIssued ?? (await reserveTag(controller.signal));
      if (!issued) return;
      if (!isCurrentGeneration(generation)) controller.abort();
      if (controller.signal.aborted) {
        await clearUnused(issued);
        return;
      }

      await runWrite(issued, controller, generation);
    } catch {
      const pending = unwrittenRef.current;
      if (pending && !mayBeOnChip.current.has(pending.tagId))
        await clearUnused(pending).catch(() => undefined);
      setStage(
        pending && mayBeOnChip.current.has(pending.tagId)
          ? { kind: "ready", issued: pending }
          : { kind: "searching" },
      );
      setRetry(true);
      setNote({
        title: "Tag write interrupted",
        tone: "warn",
        text: "The operation could not finish. Tap Retry to continue.",
      });
    } finally {
      releaseWriteHold();
      operation.current = null;
      onBusyChange?.(needsRecovery.current);
      if (closeAfterCancel.current && !needsRecovery.current) onDone?.();
      closeAfterCancel.current = false;
    }
  }

  useEffect(() => {
    let live = true;
    if (autoStart)
      queueMicrotask(() => {
        if (live) void writeAndConfirm();
      });
    return () => {
      live = false;
      if (operation.current) {
        operation.current.abort();
        return;
      }
      const pending = unwrittenRef.current;
      unwrittenRef.current = null;
      if (pending) void releaseUnwritten(pending).catch(() => undefined);
    };
    // autoStart refers to the press that mounted this instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!canWrite) operation.current?.abort();
  }, [canWrite]);

  async function cancelBeforeWrite() {
    if (operation.current) {
      closeAfterCancel.current = true;
      operation.current.abort();
      return;
    }
    const pending = unwrittenRef.current;
    if (pending && mayBeOnChip.current.has(pending.tagId)) return;
    if (pending) await clearUnused(pending);
    onDone?.();
  }

  async function runWrite(issued: IssuedTag, controller: AbortController, generation: number) {
    let current = issued;
    const { signal } = controller;
    setStage({ kind: "writing", issued: current });

    if (
      !current.offlineId &&
      idNeedsSave(idDraft, current.label) &&
      !mayBeOnChip.current.has(current.tagId)
    ) {
      setStatusLine("Saving Tag ID…");
      const renamed = await renameTagId(current.tagId, idDraft.trim(), await identity());
      if (renamed.kind !== "renamed") {
        setIdDraft(current.label ?? "");
        await clearUnused(current);
        setNote({
          title: "Tag ID not saved",
          tone: "warn",
          text: idRefusedNote(renamed.message, idDraft, null, writeLabel),
        });
        return;
      }
      void rememberSeenStockLabels(baseUrl, [renamed.label]);
      current = { ...current, label: renamed.label };
      unwrittenRef.current = current;
      setIdDraft(renamed.label);
    }

    const recoveringWrite = mayBeOnChip.current.has(current.tagId);
    const expectedChipId = recoveringWrite ? recoveryChipId.current.get(current.tagId) : undefined;

    if (current.offlineId) {
      const link = offlineLinkFor(current);
      if (link) {
        try {
          await enqueueTagLink(link);
        } catch (error) {
          unwrittenRef.current = null;
          releaseWriteHold();
          await releaseUnwritten(current);
          setStage({ kind: "searching" });
          // One tag per animal: a retry would be refused the same way.
          const taken = error instanceof Error && error.name === TAG_LINK_WAITING;
          setRetry(!taken);
          setNote(
            taken
              ? {
                  title: "Not written",
                  tone: "warn",
                  text: `${(error as Error).message} The app did not write this tag.`,
                }
              : {
                  title: "Pet link not saved",
                  tone: "warn",
                  text: `Could not save the link to ${current.petName ?? "this pet"} on this phone. The app did not write the tag. Tap Retry to try again.`,
                },
          );
          return;
        }
      }
      releaseWriteHold();
      releaseOfflineWrite.current = holdOfflineTagWrite(current.offlineId);
      await markOfflineTagWriting(current.offlineId);
    }
    if (signal.aborted || !isCurrentGeneration(generation)) {
      await clearUnused(current);
      return;
    }

    setStatusLine(
      `${recoveringWrite ? "Hold the same tag flat against your phone." : PROMPT} (${current.label ?? "new tag"})`,
    );
    chipWriteInFlight.current = true;
    let result: Awaited<ReturnType<typeof writeTagPayload>>;
    try {
      result = await writeTagPayload(
        current.payload,
        recoveringWrite ? "Hold the same tag steady to verify the code." : PROMPT,
        {
          lock,
          samePayloadOnly: recoveringWrite && !expectedChipId,
          expectedChipId,
          signal,
          stillAllowed: () => isCurrentGeneration(generation),
        },
      );
    } catch {
      // The NFC adapter did not report whether a write reached the chip.
      result = { kind: "error", writeStarted: true, message: "Keep the same tag and tap Retry." };
    } finally {
      chipWriteInFlight.current = false;
    }

    if (result.kind === "written") {
      unwrittenRef.current = null;
      mayBeOnChip.current.add(current.tagId);
      needsRecovery.current = true;
      await confirmAfterWrite(current, result.locked, generation, signal, result.lockFailed);
      return;
    }
    if (result.kind === "error") {
      if (result.writeStarted) {
        mayBeOnChip.current.add(current.tagId);
        if (result.chipId) recoveryChipId.current.set(current.tagId, result.chipId);
        needsRecovery.current = true;
      } else if (!mayBeOnChip.current.has(current.tagId)) await clearUnused(current);
      if (mayBeOnChip.current.has(current.tagId)) setStage({ kind: "ready", issued: current });
      setNote({ title: "Tag write interrupted", tone: "warn", text: result.message });
      setRetry(true);
      return;
    }
    if (mayBeOnChip.current.has(current.tagId)) {
      setStage({ kind: "ready", issued: current });
      setRetry(true);
      setNote({
        title: "Hold the same tag",
        tone: "warn",
        text: "This code may already be on the original collar. Use that collar to finish.",
      });
      return;
    }
    if (result.kind === "occupied" && !signal.aborted && isCurrentGeneration(generation)) {
      await handleOccupiedTag(current, result.existingPayload);
      return;
    }
    await clearUnused(current);
    if (result.kind === "empty") {
      setNote({
        title: "Empty tag left alone",
        tone: "info",
        text: "Use Write new tag to number a blank collar.",
      });
    }
  }

  async function handleOccupiedTag(issued: IssuedTag, existingPayload: string) {
    const check = issued.offlineId
      ? null
      : await resolveTag(existingPayload, await identity()).catch(() => null);
    const digest =
      check?.kind !== "resolved" && scope
        ? await tokenDigest(existingPayload).catch(() => null)
        : null;
    const saved = digest && scope ? await identifyOffline(scope, digest).catch(() => null) : null;
    const resolution = check?.kind === "resolved" ? check.resolution : saved?.resolution;
    await clearUnused(issued);
    setNote({
      title: "Tag left alone",
      tone: "warn",
      text: resolution
        ? (occupiedTagReason(resolution) ??
          "This tag already holds data. It was left alone. Use a blank tag.")
        : "That tag already holds data. It was left alone. Use a blank tag.",
    });
  }

  async function confirmAfterWrite(
    issued: IssuedTag,
    locked: boolean,
    generation: number,
    signal: AbortSignal,
    lockFailed?: boolean,
  ) {
    setStage({ kind: "confirming", issued });
    setStatusLine("Verifying and activating…");
    let message: string;
    let linkPending = false;
    let label = issued.label;
    function ensureSameAccount() {
      if (signal.aborted || !isCurrentGeneration(generation))
        throw new Error("The chip was written. Scan it from the original staff account to finish.");
    }
    try {
      ensureSameAccount();
      if (issued.offlineId) {
        await markOfflineTagWritten(issued.offlineId);
        await markOfflineTagConfirmed(issued.offlineId);
        onOfflineConfirmed?.();
        message = issued.petName
          ? `Saved on this phone. This tag will link to ${issued.petName} when it syncs.`
          : "Saved on this phone. This tag will be ready to link after sync.";
      } else {
        const who = await identity();
        ensureSameAccount();
        const result = await confirmWrittenTag(
          issued.payload,
          who,
          replacement ? undefined : (issued.petId ?? undefined),
        );
        ensureSameAccount();
        const confirmedLabel = result.kind === "confirmed" ? (result.label ?? label) : label;
        if (result.kind !== "confirmed") {
          // Look up the exact chip to recover a sent confirmation whose reply
          // was lost, or to show a collar activated before linking was refused.
          const found = issued.petId ? await resolveTag(issued.payload, who) : null;
          ensureSameAccount();
          const resolved = found?.kind === "resolved" ? found.resolution : null;
          if (resolved?.result === "known" && resolved.pet.petId === issued.petId) {
            message = `Active and linked to ${issued.petName ?? "the pet"}.`;
          } else if (
            result.kind === "refused" &&
            resolved?.result === "unassigned" &&
            resolved.awaitingVerification === false &&
            !replacement
          ) {
            linkPending = true;
            label = resolved.label ?? label;
            message = result.message;
          } else {
            throw new Error(result.message);
          }
        } else if (replacement && confirmedLabel) {
          label = confirmedLabel;
          // Keep the old collar active until the verified new collar is ready to swap.
          const swapped = await actOnTag(
            replacement.oldTagId,
            "replace_from_storage",
            { reason: replacement.reason, storageId: confirmedLabel },
            who,
          );
          ensureSameAccount();
          if (swapped.kind === "offline") throw new Error(swapped.message);
          linkPending = swapped.kind === "refused";
          message = swapped.message;
        } else {
          label = result.label ?? label;
          linkPending = Boolean(replacement || (issued.petId && !result.linked));
          message = result.message;
        }
        if (linkPending) {
          message += replacement
            ? " The replacement is in Tag storage. Check the pet before replacing from storage."
            : " Check the pet before linking this tag from storage.";
        }
      }

      if (lockFailed) message += " Permanent locking did not take.";
      if (locked) message += " The chip is permanently locked.";
    } catch (error) {
      setStage({ kind: "written", issued, locked, lockFailed });
      setNote({
        title: "Tag activation incomplete",
        tone: "warn",
        text:
          error instanceof Error
            ? error.message
            : "The chip is written. Tap Retry to finish activation.",
      });
      return;
    }
    needsRecovery.current = false;
    setIdDraft("");
    setLock(false);
    setRetry(false);
    setStage({
      kind: "confirmed",
      message,
      label,
      linkPending,
      batch: !issued.petName && !replacement,
    });
    onConfirmed?.();
  }

  async function retryConfirmation(written: Extract<Stage, { kind: "written" }>) {
    if (operation.current || !canWrite) return;
    const controller = new AbortController();
    operation.current = controller;
    onBusyChange?.(true);
    try {
      await confirmAfterWrite(
        written.issued,
        written.locked,
        writeGeneration.current ?? currentGeneration(),
        controller.signal,
        written.lockFailed,
      );
    } finally {
      operation.current = null;
      onBusyChange?.(needsRecovery.current);
    }
  }

  function closeWriter() {
    needsRecovery.current = false;
    unwrittenRef.current = null;
    setRetry(false);
    setNote(null);
    setStage({ kind: "searching" });
    onBusyChange?.(false);
    onDone?.();
  }

  if (!canWrite)
    return onDone && stage.kind !== "searching" ? (
      <Card>
        <Banner tone="warn" title="Tag writing is unavailable">
          <Text>Staff access changed. If this collar was written, scan it later to finish.</Text>
        </Banner>
        <Button label="Close" variant="secondary" onPress={closeWriter} />
      </Card>
    ) : null;

  if (stage.kind === "confirmed") {
    return (
      <Card>
        {stage.label ? (
          <Text style={{ fontSize: 28, fontWeight: "700" }}>{stage.label}</Text>
        ) : null}
        <Banner
          tone={stage.linkPending ? "warn" : "ok"}
          title={stage.linkPending ? "Active in tag storage" : "Tag verified"}
        >
          <Text style={{ fontSize: 15 }}>{stage.message}</Text>
        </Banner>
        {stage.label ? (
          <Button
            label="Copy Tag ID"
            variant="secondary"
            onPress={() => Clipboard.setString(stage.label!)}
          />
        ) : null}
        {stage.batch ? (
          <Button
            label="Write another tag"
            icon="nfc"
            onPress={() => void writeAndConfirm()}
            disabled={disabled}
          />
        ) : null}
        {onDone ? <Button label="Close" variant="secondary" onPress={closeWriter} /> : null}
      </Card>
    );
  }

  if (busy) {
    return (
      <Card>
        <Banner
          tone="info"
          title={
            stage.kind === "issuing"
              ? "Preparing Tag ID…"
              : stage.kind === "confirming"
                ? "Verifying and activating…"
                : "Writing tag"
          }
        >
          {stage.kind === "writing" ? <Text>{statusLine}</Text> : null}
        </Banner>
        {stage.kind !== "confirming" ? (
          <Button label="Cancel" variant="secondary" onPress={() => void cancelBeforeWrite()} />
        ) : null}
      </Card>
    );
  }

  const noteBanner = (
    <>
      {note ? (
        <Banner title={note.title} tone={note.tone}>
          <Text>{note.text}</Text>
        </Banner>
      ) : null}
      {releaseWarning ? (
        <Banner title="Unused Tag ID" tone="warn">
          <Text>The unused reservation could not be released. Check Tag storage.</Text>
        </Banner>
      ) : null}
    </>
  );
  if (stage.kind === "written") {
    return (
      <Card>
        {noteBanner}
        {stage.issued.label ? <Text>{stage.issued.label}</Text> : null}
        <Button label="Retry" onPress={() => void retryConfirmation(stage)} />
        <Button label="Close and scan later" variant="secondary" onPress={closeWriter} />
      </Card>
    );
  }

  const canAdjustOptions = !issued || !mayBeOnChip.current.has(issued.tagId);
  const label = retry ? "Retry" : writeLabel;
  return (
    <Card>
      <CardTitle>
        {replacement
          ? "Replacement collar"
          : chosenPet
            ? `Write tag for ${chosenPet.name}`
            : "Write an ID to this tag"}
      </CardTitle>
      {noteBanner}
      <Button
        label={label}
        icon="nfc"
        onPress={() => void writeAndConfirm(issued ?? undefined)}
        disabled={disabled}
      />
      {canAdjustOptions ? (
        <TagWriteOptions
          settings={{ label: idDraft, lock }}
          onChange={(settings) => {
            setIdDraft(settings.label);
            setLock(settings.lock);
          }}
          disabled={disabled}
        >
          {!target && !issued ? (
            chosenPet ? (
              <Button
                label={`Clear pet: ${chosenPet.name}`}
                variant="secondary"
                onPress={() => choosePet(null)}
              />
            ) : (
              <TagPetPicker baseUrl={baseUrl} identity={identity} onChoose={choosePet} />
            )
          ) : null}
        </TagWriteOptions>
      ) : null}
      {!canAdjustOptions ? (
        <Button label="Close and scan later" variant="secondary" onPress={closeWriter} />
      ) : null}
      {onDone && canAdjustOptions ? (
        <Button label="Cancel" variant="secondary" onPress={() => void cancelBeforeWrite()} />
      ) : null}
    </Card>
  );
}
