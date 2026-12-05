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

/** The animal a tag is linked to: one in the register, or one still waiting on this phone. */
export type OfflineTagLinkTarget =
  | { petId: string; petClientOperationId?: undefined }
  | { petClientOperationId: string; petId?: undefined };

/**
 * Linking a tag from storage to an animal, queued until the phone syncs.
 *
 * Two places use it:
 *   * an animal ALREADY in the register, opened from its saved copy with no
 *     signal — the link is queued with the animal's server id;
 *   * an animal saved on this phone and still WAITING to sync — the link is
 *     queued behind the operation that creates it, exactly as a tag picked on
 *     the registration form is, so a tag already written and confirmed can be
 *     used without writing a blank one.
 *
 * The choice is the same list the capture form offers — Tag storage (live, or
 * as last saved on this phone) plus tags numbered here — minus tags another
 * queued link has already taken. Nothing is decided on the phone: when it is
 * sent, the server checks the animal can still take a tag and the tag is still
 * free, and a refusal shows in the Queue with its reason.
 */
export function OfflineTagLink({
  baseUrl,
  role,
  target,
  petName,
  onQueued,
}: {
  baseUrl: string;
  role: UserRole;
  target: OfflineTagLinkTarget;
  petName: string;
  /** Called once the link is saved on this phone. */
  onQueued?: () => void;
}) {
  const styles = useStyles();
  const { session } = useSession();
  const identity = useIdentity(baseUrl, role);
  const stock = useBrowse(
    async () => stockWithSavedCopy(await identity(), session?.profileId),
    [identity, session?.profileId],
  );
  const waiting = target.petClientOperationId !== undefined;
  const targetKey = target.petClientOperationId ?? target.petId;
  const [choice, setChoice] = useState("");
  const [queued, setQueued] = useState<string | null>(null);
  /** Tags other queued links already hold: offering them again would only be refused. */
  const [taken, setTaken] = useState<{
    labels: Set<string>;
    tagIds: Set<string>;
    offline: Set<string>;
  }>({ labels: new Set(), tagIds: new Set(), offline: new Set() });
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
      const forThis = (link: (typeof links)[number]) =>
        waiting ? link.petClientOperationId === targetKey : link.petId === targetKey;
      const own = links.find(
        (link) => forThis(link) && link.status === "pending" && mine(link.owner),
      );
      const open = links.filter((link) => link.status === "pending");
      if (!live) return;
      if (own) setQueued(own.label);
      setTaken({
        labels: new Set(open.filter((l) => !l.offlineTagId).map((l) => l.label.toUpperCase())),
        tagIds: new Set(
          open.map((l) => l.tagId).filter((id): id is string => typeof id === "string"),
        ),
        offline: new Set(
          open.map((l) => l.offlineTagId).filter((id): id is string => typeof id === "string"),
        ),
      });
    });
    return () => {
      live = false;
    };
  }, [targetKey, waiting, session?.profileId, baseUrl]);

  const options = (stock.problem ? [] : (stock.data?.rows ?? [])).filter(
    (tag) =>
      tag.status === "active" &&
      (tag.offlineTagId
        ? !taken.offline.has(tag.offlineTagId)
        : !taken.tagIds.has(tag.id) && !taken.labels.has(tag.label.toUpperCase())),
  );
  const chosen = options.find((tag) => tag.id === choice);

  async function queue() {
    if (!chosen || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const where = target.petClientOperationId
        ? { petClientOperationId: target.petClientOperationId }
        : { petId: target.petId! };
      await enqueueTagLink({
        ...where,
        petName,
        label: chosen.label,
        /*
          A tag from the office's storage is linked by its permanent ID, as the
          Scan tab's link does: a label can be renamed before the phone syncs.
          One numbered here has no permanent ID yet; it links by its numbering.
        */
        ...(chosen.offlineTagId ? { offlineTagId: chosen.offlineTagId } : { tagId: chosen.id }),
      });
      setQueued(chosen.label);
      setChoice("");
      onQueued?.();
    } catch (error) {
      setProblem(
        // TagLinkWaitingError, by name (see tag-assign.tsx).
        error instanceof Error && error.name === "TagLinkWaitingError"
          ? error.message
          : "This phone could not save the link. Nothing was queued; try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardTitle>{waiting ? "Link a tag from storage" : "Link a tag (no connection)"}</CardTitle>
      {queued ? (
        <Banner tone="info" title={`Tag ${queued} will be linked`}>
          <Text style={styles.bodyText}>
            {waiting
              ? "Saved on this phone. It is linked once this animal reaches the register, if the tag is still free; the Queue says if it is refused."
              : "Saved on this phone. It is linked when there is a signal, if the animal still has no tag and the tag is still free; the Queue says if it is refused."}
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
              : stock.data
                ? "Tag storage as the office holds it now."
                : "Tag storage is not saved on this phone yet; open it once with a signal."}
          </Hint>
          <Button
            label={waiting ? "Link when it syncs" : "Link when back online"}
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
