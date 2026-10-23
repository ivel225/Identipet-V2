/**
 * Who a queued capture belongs to.
 *
 * Everything the phone queues — records, photographs, tag links, tags numbered
 * offline — is sent with the credentials of whoever is signed in WHEN IT SYNCS.
 * On a phone shared between officers that was the next person to sign in, so a
 * household one officer captured could reach the register as another's work,
 * and the audit trail would name the wrong person.
 *
 * Wiping the queue on sign-out would fix that by losing unsent captures, which
 * is worse. Instead each item remembers who queued it, against which server,
 * and is only sent while that person is signed in to it. Somebody else's items
 * wait, visible in the Queue, until their owner signs in again.
 *
 * The owner is set here by the session (App.tsx) rather than passed to every
 * capture screen, so no screen can forget it.
 */

export interface QueueOwner {
  profileId: string;
  baseUrl: string;
  displayName: string;
}

let current: QueueOwner | null = null;

/** Called by the session whenever who is signed in, or where, changes. */
export function setQueueOwner(owner: QueueOwner | null): void {
  current = owner;
}

/** Whoever is signed in now, to stamp on something being queued. */
export function queueOwner(): QueueOwner | undefined {
  return current ?? undefined;
}

/**
 * Whether an item may be sent by this identity.
 *
 * An item with no owner was queued before owners were recorded, or while
 * nobody was signed in: it is sent by whoever is signed in, as it always was.
 */
export function sendableBy(
  owner: QueueOwner | undefined,
  identity: { profileId?: string | null; baseUrl: string },
): boolean {
  if (!owner) return true;
  return owner.profileId === identity.profileId && owner.baseUrl === identity.baseUrl;
}
