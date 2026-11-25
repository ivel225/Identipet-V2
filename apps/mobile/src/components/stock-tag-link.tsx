import { useState } from "react";
import { View } from "react-native";
import type { DeviceTaggablePet, UserRole } from "@identipet/domain";
import { Text } from "./text";
import { Button, Field, List, ListRow, useStyles } from "./ui";
import { linkTagToPet, searchPets } from "../api";
import { useSession } from "../use-session";

/**
 * Link a tag from storage to an animal, from the tag's own scan result.
 *
 * Tag storage tells staff to do exactly this ("tap it on the Scan tab — the app
 * reads its code and asks which animal it belongs to"), but the scan result
 * only said "not linked to a pet yet". The same search the blank-tag flow uses;
 * the server decides whether the animal can take a tag and the tag is free.
 * Online only: offline, a link is queued from the animal's saved copy instead.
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
  const { token } = useSession();
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<DeviceTaggablePet[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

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
      else setNote({ ok: false, text: result.message });
    } finally {
      setBusy(false);
    }
  }

  async function link(pet: DeviceTaggablePet) {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      const result = await linkTagToPet(pet.id, label, await identity());
      if (result.kind === "linked") {
        setMatches(null);
        setNote({
          ok: true,
          text: `${result.label} is now ${pet.name}'s tag. Tap it again to open the profile.`,
        });
        onLinked?.(pet, result.label);
      } else {
        setNote({ ok: false, text: result.message });
      }
    } finally {
      setBusy(false);
    }
  }

  if (note?.ok) return <Text style={styles.bodyText}>{note.text}</Text>;

  return (
    <View style={{ gap: 8, marginTop: 10 }}>
      <Field
        label="Link to an animal"
        value={query}
        onChangeText={setQuery}
        placeholder="Pet name, breed or markings"
        autoCapitalize="none"
        returnKeyType="go"
        onSubmitEditing={() => void search()}
      />
      <Button
        label="Search"
        variant="secondary"
        onPress={() => void search()}
        busy={busy && matches === null}
        disabled={query.trim().length < 2}
      />
      {matches && matches.length === 0 ? <Text style={styles.hint}>No animal matches.</Text> : null}
      {matches && matches.length > 0 ? (
        <List>
          {matches.map((pet, index) => (
            <ListRow
              key={pet.id}
              first={index === 0}
              title={pet.name}
              meta={
                pet.hasLiveTag
                  ? `Owner: ${pet.ownerName} · already has a tag`
                  : `Owner: ${pet.ownerName}`
              }
              onPress={pet.hasLiveTag ? undefined : () => void link(pet)}
            />
          ))}
        </List>
      ) : null}
      {note ? <Text style={styles.hint}>{note.text}</Text> : null}
    </View>
  );
}
