import { useEffect, useState } from "react";
import { View } from "react-native";
import { Text } from "./text";
import type { UserRole } from "@identipet/domain";
import { Banner, Button, Card, CardTitle, Hint, useStyles } from "./ui";
import { Select } from "./select";
import { enqueueTagLink, tagLinks } from "../tag-links";
import { savedAgo, stockWithSavedCopy } from "../stock-cache";
import { useBrowse, useIdentity } from "../use-register";
import { useSession } from "../use-session";
import { queueOwner, sendableBy } from "../queue-owner";

/**
 * Linking a tag to an animal ALREADY in the register, with no signal.
 *
 * Shown on the animal's saved copy to staff with `manage_tags`. The choice is
 * the same list the capture form offers offline — Tag storage as last saved on
 * this phone, plus tags numbered here — and the link is queued with the
 * animal's server id (tag-links.ts). Nothing is decided on the phone: when it
 * is sent, the server checks the animal can still take a tag and the tag is
 * still free, and a refusal shows in the Queue with its reason.
 */
export function OfflineTagLink({
  baseUrl,
  role,
  petId,
  petName,
}: {
  baseUrl: string;
  role: UserRole;
  petId: string;
  petName: string;
}) {
  const styles = useStyles();
  const { session } = useSession();
  const identity = useIdentity(baseUrl, role);
  const stock = useBrowse(
    async () => stockWithSavedCopy(await identity(), session?.profileId),
    [identity, session?.profileId],
  );
  const [choice, setChoice] = useState("");
  const [queued, setQueued] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // One queued link per animal at a time: a second would only be refused.
  useEffect(() => {
    let live = true;
    setQueued(null);
    void tagLinks().then((links) => {
      // Only this account's links: another officer's are theirs, and not shown.
      const mine = (owner: Parameters<typeof sendableBy>[0]) =>
        sendableBy(owner, {
          profileId: session?.profileId ?? null,
          baseUrl: queueOwner()?.baseUrl ?? baseUrl,
        });
      const waiting = links.find(
        (link) => link.petId === petId && link.status === "pending" && mine(link.owner),
      );
      if (live && waiting) setQueued(waiting.label);
    });
    return () => {
      live = false;
    };
  }, [petId, session?.profileId, baseUrl]);

  const options = (stock.problem ? [] : (stock.data?.rows ?? [])).filter(
    (tag) => tag.status === "active",
  );
  const chosen = options.find((tag) => tag.id === choice);

  async function queue() {
    if (!chosen || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await enqueueTagLink({
        petId,
        petName,
        label: chosen.label,
        offlineTagId: chosen.offlineTagId,
      });
      setQueued(chosen.label);
      setChoice("");
    } catch {
      setProblem("This phone could not save the link. Nothing was queued; try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>Link a tag (no connection)</CardTitle>
      {queued ? (
        <Banner tone="info" title={`Tag ${queued} will be linked`}>
          <Text style={styles.bodyText}>
            Saved on this phone. It is linked when there is a signal, if the animal still has no tag
            and the tag is still free; the Queue says if it is refused.
          </Text>
        </Banner>
      ) : (
        <View style={{ gap: 8 }}>
          <Select
            label="Tag from storage"
            value={choice}
            options={[
              {
                id: "",
                label:
                  options.length > 0 ? "Choose a tag" : "No confirmed tags saved on this phone",
              },
              ...options.map((tag) => ({
                id: tag.id,
                label: tag.offlineTagId ? `${tag.label} · numbered on this phone` : tag.label,
              })),
            ]}
            onChange={setChoice}
          />
          <Hint>
            {stock.data?.savedAt
              ? `Tag storage as saved on this phone ${savedAgo(stock.data.savedAt)} ago.`
              : "Tag storage is not saved on this phone yet; open it once with a signal."}
          </Hint>
          <Button
            label="Link when back online"
            onPress={() => void queue()}
            busy={busy}
            disabled={!chosen}
          />
          {problem ? (
            <Banner tone="bad" title="Not saved">
              <Text style={styles.bodyText}>{problem}</Text>
            </Banner>
          ) : null}
        </View>
      )}
    </Card>
  );
}
