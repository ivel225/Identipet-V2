import { Alert } from "react-native";
import { snapshot } from "./outbox";
import { offlineTags } from "./offline-tags";
import { pendingPhotos } from "./photos";
import { queueOwner, sendableBy, type QueueOwner } from "./queue-owner";
import { tagLinks } from "./tag-links";

/**
 * How much of the signed-in person's work has not reached the office yet.
 *
 * Asked before signing out. Nothing is lost by signing out — queued items keep
 * their owner and are sent the next time that person signs in — but somebody
 * handing the phone to a colleague should know their captures are still on it
 * and will not go until they come back.
 */
export async function unsentForCurrentOwner(): Promise<number> {
  const owner = queueOwner();
  if (!owner) return 0;
  const mine = (itemOwner: QueueOwner | undefined) => sendableBy(itemOwner, owner);

  const [queue, photos, links, numbered] = await Promise.all([
    snapshot(),
    pendingPhotos(),
    tagLinks(),
    offlineTags(),
  ]);

  return (
    // The queue is already this account's own (sealed per account and server).
    queue.items.filter((i) => i.state !== "synced").length +
    photos.filter((p) => mine(p.owner)).length +
    links.filter((l) => mine(l.owner)).length +
    numbered.filter((t) => t.sync !== "registered" && t.stage !== "prepared" && mine(t.owner))
      .length
  );
}

/** Sign out, first saying so if this person still has work waiting to send. */
export function signOutWithWarning(signOut: () => Promise<void>): void {
  void unsentForCurrentOwner().then((count) => {
    if (count === 0) {
      void signOut();
      return;
    }
    const one = count === 1;
    Alert.alert(
      "Not everything has been sent",
      `${count} item${one ? " has" : "s have"} not reached the office yet. ${one ? "It stays" : "They stay"} on this phone and ${one ? "is" : "are"} sent the next time you sign in here, not under anyone else's account.`,
      [
        { text: "Stay signed in", style: "cancel" },
        { text: "Sign out", style: "destructive", onPress: () => void signOut() },
      ],
    );
  });
}
