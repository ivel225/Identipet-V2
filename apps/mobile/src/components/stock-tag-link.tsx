import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import {
  SUGGESTION_DELAY_MS,
  SUGGESTION_LIMIT,
  type DeviceTaggablePet,
  type UserRole,
} from "@identipet/domain";
import { Text } from "./text";
import { Field, List, ListRow, useStyles } from "./ui";
import { linkTagToPet, searchPets, type RequestIdentity } from "../api";
import { viewerCan } from "../auth";
import { useOfflinePetSuggestions, type OfflinePetChoice } from "../picker-suggestions";
import { queueOwner, sendableBy } from "../queue-owner";
import { enqueueTagLink, tagLinks } from "../tag-links";
import { refreshStockQuietly, savedStock } from "../stock-cache";
import { useSession } from "../use-session";

/**
 * Link a tag from storage to an animal, from the tag's own scan result.
 *
 * Tag storage tells staff to do exactly this ("tap it on the Scan tab — the app
 * reads its code and asks which animal it belongs to"), but the scan result
 * only said "not linked to a pet yet". The same search the blank-tag flow uses;
 * the server decides whether the animal can take a tag and the tag is free.
 * Offline, it lists saved pets on this phone and queues the link in `tag-links`
 * so the server checks both pet and tag when signal returns.
 */
export function StockTagLink({
  label,
  baseUrl,
  role,
  onLinked,
}: {
  label: string;
  baseUrl: string;
  role: UserRole;
  onLinked?: (pet: DeviceTaggablePet, label: string) => void;
}) {
  const styles = useStyles();
  const { token, session } = useSession();
  const canLink = viewerCan(
    session && Array.isArray(session.capabilities) ? session : null,
    role,
    "manage_tags",
  );
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [linking, setLinking] = useState(false);
  const [offline, setOffline] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const requestSeq = useRef(0);

  const offlinePets = useOfflinePetSuggestions(offline && canLink, query, baseUrl);

  async function identity(): Promise<RequestIdentity> {
    return { baseUrl, role, accessToken: await token(baseUrl) };
  }

  const identityRef = useRef(identity);
  useEffect(() => {
    identityRef.current = identity;
  });

  useEffect(() => {
    if (!canLink) return;
    const trimmed = query.trim();
    const seq = ++requestSeq.current;
    let cancelled = false;

    async function run() {
      setSearching(true);
      setNote((current) => (current?.ok ? current : null));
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
          setNote({ ok: false, text: result.message });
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
  }, [canLink, query, baseUrl, role]);

  /*
    The scanned tag's permanent ID, from the Tag storage list refreshed while
    this result is open (the office has just named this label, so the list read
    now names the same collar). A queued link is made by that ID, through the
    route tag-links.ts already uses (POST /api/tags/:id/link): a label renamed
    or reused before the phone is back can then never attach another collar.
  */
  const stockRead = useRef<Promise<void> | null>(null);
  useEffect(() => {
    if (!canLink) return;
    stockRead.current = (async () => {
      try {
        await refreshStockQuietly(await identityRef.current(), { force: true });
      } catch {
        // No signal: the saved list, if any, is what there is.
      }
    })();
  }, [canLink, label, baseUrl]);

  async function scannedTagId(): Promise<string | null> {
    await stockRead.current;
    const saved = await savedStock(baseUrl);
    const wanted = label.trim().toUpperCase();
    const matches = (saved?.rows ?? []).filter((row) => row.label.trim().toUpperCase() === wanted);
    // Two rows under one label is a list caught mid-rename: name neither.
    return matches.length === 1 ? matches[0].id : null;
  }

  async function queueOfflineLink(pet: OfflinePetChoice) {
    const tagId = await scannedTagId();
    if (!tagId) {
      setNote({
        ok: false,
        text: `${label} was not queued: this phone has no saved Tag storage entry for it, so it cannot be sure which tag the ID names later. Link it when there is a signal.`,
      });
      return;
    }

    const existing = typeof tagLinks === "function" ? await tagLinks() : [];
    const profileId = session?.profileId ?? null;
    const ownerBaseUrl =
      (typeof queueOwner === "function" ? queueOwner()?.baseUrl : undefined) ?? baseUrl;
    const sameTag = (item: (typeof existing)[number]) =>
      item.tagId ? item.tagId === tagId : item.label.toUpperCase() === label.toUpperCase();
    const duplicate = existing.find(
      (item) =>
        item.status === "pending" &&
        sendableBy(item.owner, { profileId, baseUrl: ownerBaseUrl }) &&
        (sameTag(item) ||
          (pet.petClientOperationId
            ? item.petClientOperationId === pet.petClientOperationId
            : item.petId === pet.id)),
    );
    if (duplicate) {
      setNote({
        ok: false,
        text: sameTag(duplicate)
          ? `${label} already has a link waiting in Queue.`
          : `${pet.name} already has a link waiting in Queue (${duplicate.label}).`,
      });
      return;
    }

    await enqueueTagLink(
      pet.petClientOperationId
        ? { petClientOperationId: pet.petClientOperationId, petName: pet.name, label, tagId }
        : { petId: pet.id, petName: pet.name, label, tagId },
    );
    setMatches(null);
    setNote({
      ok: true,
      text: `Saved on this phone. ${label} will link to ${pet.name} when there is a signal; check Queue if the office refuses it.`,
    });
  }

  async function link(pet: OfflinePetChoice) {
    if (!canLink || linking) return;
    setLinking(true);
    setNote(null);
    try {
      if (pet.petClientOperationId) {
        await queueOfflineLink(pet);
        return;
      }
      let result: Awaited<ReturnType<typeof linkTagToPet>>;
      try {
        result = await linkTagToPet(pet.id, label, await identity());
      } catch {
        result = { kind: "offline", message: "Could not reach the server." };
      }
      if (result.kind === "linked") {
        setMatches(null);
        setNote({
          ok: true,
          text: `${result.label} is now ${pet.name}'s tag. Tap it again to open the profile.`,
        });
        onLinked?.(pet, result.label);
      } else if (result.kind === "offline") {
        setOffline(true);
        await queueOfflineLink(pet);
      } else {
        setNote({ ok: false, text: result.message });
      }
    } catch (error) {
      setNote({
        ok: false,
        // TagLinkWaitingError, by name (see tag-assign.tsx): the animal already has a link waiting.
        text:
          error instanceof Error && error.name === "TagLinkWaitingError"
            ? error.message
            : "This phone could not save the link. Nothing was queued; try again.",
      });
    } finally {
      setLinking(false);
    }
  }

  if (!canLink) return null;
  if (note?.ok) return <Text style={styles.bodyText}>{note.text}</Text>;

  const trimmed = query.trim();
  const visibleMatches: OfflinePetChoice[] = offline ? offlinePets.pets : (matches ?? []);

  return (
    <View style={{ gap: 8, marginTop: 10 }}>
      <Field
        label="Link to an animal"
        value={query}
        onChangeText={setQuery}
        placeholder="Pet name, breed or markings"
        autoCapitalize="none"
      />
      {offline ? (
        offlinePets.accessBlocked ? (
          <Text style={styles.hint}>
            Could not reach the server. Saved copies are hidden until this account checks in online.
          </Text>
        ) : offlinePets.loading && offlinePets.poolCount === 0 ? (
          <Text style={styles.hint}>Loading saved animals…</Text>
        ) : offlinePets.poolCount === 0 ? (
          <Text style={styles.hint}>
            Could not reach the server. No saved animals on this phone yet.
          </Text>
        ) : (
          <Text style={styles.hint}>
            Could not reach the server. Showing saved records on this phone.
          </Text>
        )
      ) : null}
      {!offline && searching && matches === null ? (
        <Text style={styles.hint}>Loading animals…</Text>
      ) : null}
      {offline &&
      !offlinePets.accessBlocked &&
      !offlinePets.loading &&
      offlinePets.poolCount > 0 &&
      visibleMatches.length === 0 ? (
        <Text style={styles.hint}>No saved animal matches.</Text>
      ) : null}
      {!offline && !searching && matches && matches.length === 0 ? (
        <Text style={styles.hint}>
          {trimmed ? "No animal matches." : "No registered animals yet."}
        </Text>
      ) : null}
      {visibleMatches.length > 0 ? (
        <List>
          {visibleMatches.map((pet, index) => (
            <ListRow
              key={pet.id}
              first={index === 0}
              title={pet.name}
              meta={
                pet.hasLiveTag
                  ? `Owner: ${pet.ownerName} · already has a tag`
                  : `Owner: ${pet.ownerName}`
              }
              onPress={pet.hasLiveTag || linking ? undefined : () => void link(pet)}
            />
          ))}
        </List>
      ) : null}
      {note ? <Text style={styles.hint}>{note.text}</Text> : null}
    </View>
  );
}
